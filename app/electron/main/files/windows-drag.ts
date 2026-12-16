import childProcess from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import root from '../../root.cjs'

const filename = 'RemoteDrag.exe'
let dev: string | undefined
export function buildRemoteDrag(dir: string) {
  const system = process.env.SystemRoot
  if (!system) throw Error('未找到 Windows 系统目录。')
  fs.mkdirSync(dir, { recursive:true })
  const exe = path.join(dir, filename)
  const framework = path.join(system,'Microsoft.NET','Framework64','v4.0.30319')
  childProcess.execFileSync(path.join(framework,'csc.exe'), [
    '/nologo','/target:exe','/platform:x64','/optimize+','/r:Microsoft.CSharp.dll','/r:System.Drawing.dll','/r:Accessibility.dll',
    ...['WindowsBase','UIAutomationClient','UIAutomationTypes'].map(name => '/r:' + path.join(framework,'WPF',name+'.dll')),
    '/out:' + exe, path.join(root,'scripts/windows/RemoteDrag.cs')
  ], { windowsHide:true })
  return exe
}

export type ReleasePoint = {x:number,y:number}
const reasons:Record<number,string> = {
  10:'请松手到资源管理器或桌面', 11:'请拖到文件列表区域', 12:'无法识别鼠标下的项目，请在目录空白处松手',
  13:'无法确定资源管理器当前标签页', 14:'落点不是可用文件夹，请在普通目录空白处松手', 15:'松手后窗口发生变化，请重试',
  20:'无法区分桌面图标和空白区域', 21:'Windows 桌面目录不可用', 22:'请拖到桌面空白处或普通文件夹图标上'
}

// The isolated viewer supplies a mouse-up position, never a destination path.
// Resolve it once, before any request for Apple file contents.
export async function resolveDrop(packaged:boolean, signal:AbortSignal, point:ReleasePoint) {
  signal.throwIfAborted()
  const exe = packaged ? path.join(root,filename) : (dev ??= buildRemoteDrag(path.join(root,'.cache')))
  let output:string
  try {
    output = await new Promise<string>((resolve,reject) => {
      childProcess.execFile(exe,[String(point.x),String(point.y)],
        {windowsHide:true,signal,timeout:8000,encoding:'utf8',maxBuffer:256*1024},
        (err,stdout) => err ? reject(err) : resolve(stdout.trim()))
    })
  } catch (e) {
    signal.throwIfAborted()
    const code = e && typeof e === 'object' && 'code' in e ? Number(e.code) : 0
    if (reasons[code]) throw Error(reasons[code] + ' (D' + code + ')')
    throw Error('Windows 落点识别程序启动失败或超时 (D16)')
  }
  const target = Buffer.from(output,'base64').toString('utf8')
  if (!path.isAbsolute(target) || /[\0\r\n]/.test(target)) throw Error('Windows 目录无效 (D17)')
  return target
}

export async function receiveDrop(target:string, signal:AbortSignal, materialize:(folder:string) => Promise<string>) {
  signal.throwIfAborted()
  if (!(await fs.promises.stat(target)).isDirectory()) throw Error('目标目录不可用 (D18)')
  await fs.promises.access(target,fs.constants.W_OK)
  signal.throwIfAborted()
  const stage = await fs.promises.mkdtemp(path.join(os.tmpdir(),'LinkDesk-drop-'))
  try {
    signal.throwIfAborted()
    const file = await materialize(stage)
    signal.throwIfAborted()
    const dir = (await fs.promises.lstat(file)).isDirectory()
    const {name,ext,base} = path.parse(file)
    // Reserve a new destination. Never overwrite a file or merge into an
    // existing folder (which might itself be a junction).
    for (let i=0;i<1000;i++) {
      signal.throwIfAborted()
      const suffix = ' (' + i + ')'
      const leaf = !i ? base : dir ? base+suffix : name+suffix+ext
      const dest = path.join(target,leaf)
      try {
        if (dir) await fs.promises.mkdir(dest)
        else await fs.promises.copyFile(file,dest,fs.constants.COPYFILE_EXCL)
      } catch (e) {
        if (e instanceof Error && 'code' in e && e.code === 'EEXIST') continue
        throw e
      }
      if (dir) {
        for (const entry of await fs.promises.readdir(file)) {
          await fs.promises.cp(path.join(file,entry),path.join(dest,entry),{
            recursive:true,force:false,errorOnExist:true,filter:async source => {
              signal.throwIfAborted()
              const stat = await fs.promises.lstat(source)
              if (!stat.isFile() && !stat.isDirectory()) throw Error('暂存文件已变化，停止复制。')
              return true
            }
          })
        }
      }
      return dest
    }
    throw Error('目标目录中重名文件过多。')
  } finally {
    await fs.promises.rm(stage,{recursive:true,force:true,maxRetries:3}).catch(() => {})
  }
}
