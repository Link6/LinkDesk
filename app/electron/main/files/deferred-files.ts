import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import fs from 'node:fs'
import path from 'node:path'
import root from '../../root.cjs'

const filename = process.platform === 'win32' ? 'ClipboardOwner.exe' : 'ClipboardOwner'
let dev:string | undefined
export function buildClipboardOwner(dir:string) {
  fs.mkdirSync(dir,{recursive:true})
  const exe = path.join(dir,filename)
  if (process.platform === 'win32') {
    const system = process.env.SystemRoot
    if (!system) throw Error('未找到 Windows 系统目录。')
    execFileSync(path.join(system,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'), [
      '/nologo','/target:exe','/platform:x64','/optimize+','/r:System.Windows.Forms.dll',
      '/out:'+exe,path.join(root,'scripts/windows/ClipboardOwner.cs')
    ],{windowsHide:true})
  } else {
    execFileSync('/usr/bin/clang',['-arch','arm64','-fobjc-arc','-framework','AppKit',
      path.join(root,'scripts/ClipboardOwner.m'),'-o',exe])
  }
  return exe
}

// The native pasteboard callback is synchronous. Its process can wait for
// stdin while Electron continues driving FileCopy/RDP and cancellation.
// Only the completed *local* paths cross the pipe, never remote credentials.
export type OfferFiles = (version:number, count:number, controller:AbortController,
  render:()=>Promise<string[]>, rendered:(version:number)=>void) => Promise<number>

export function clipboardOwner(packaged:boolean):OfferFiles {
  return async (version,count,controller,render,rendered) => {
    const {signal} = controller
    signal.throwIfAborted()
    const exe = packaged ? path.join(root,filename) :
      (dev ??= buildClipboardOwner(path.join(root,'.cache')))
    const child = spawn(exe,[String(version),String(count),String(process.pid)],{windowsHide:true})
    const ready = Promise.withResolvers<number>()
    const stop = () => { child.kill() }
    let timer = setTimeout(stop,5000)
    let started = false, requested = false, sent = false, completed = false
    const close = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort',stop)
      ready.reject(Error('无法登记剪贴板文件，请重新复制。'))
      if (!completed) controller.abort()
    }
    signal.addEventListener('abort',stop,{once:true})
    child.once('error',close)
    child.once('close',close)
    child.stdin.on('error',stop)
    child.stderr.resume()
    createInterface({input:child.stdout}).on('line',line=>{
      if (signal.aborted) return
      if (!started && /^READY [0-9]+$/.test(line)) {
        started = true
        clearTimeout(timer)
        ready.resolve(Number(line.slice(6)))
      } else if (started && !requested && line==='PASTE') {
        requested = true
        // PASTE means a request for file data, including from background
        // readers. READY and PASTE may arrive together. Let the caller store the
        // version and finish the registration before beginning the transfer.
        setImmediate(()=>{
          if (signal.aborted) return
          void render().then(files=>{
            signal.throwIfAborted()
            if (files.length!==count || files.some(file=>!path.isAbsolute(file)||file.includes('\0'))) throw Error()
            // Bound only the native acknowledgement, not the download.
            sent = true
            timer = setTimeout(stop,5000)
            child.stdin.end(Buffer.from(files.join('\0')+'\0\0','utf16le').toString('base64')+'\n')
          }).catch(stop)
        })
      } else if (sent && !completed && /^DONE [0-9]+$/.test(line)) {
        clearTimeout(timer)
        completed = true
        signal.removeEventListener('abort',stop)
        rendered(Number(line.slice(5)))
      } else stop()
    })
    return ready.promise
  }
}
