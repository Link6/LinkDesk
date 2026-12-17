import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { createReadStream } from 'node:fs'
import { createRequire } from 'node:module'
import type { Device } from '../../../../contracts/device.ts'
import type { FileRequest, TransferProgress, TransferTarget, ViewerApi } from '../../../../contracts/viewer-ui.ts'
import type { TransferSettings } from '../application/storage.ts'
import { type ReleasePoint, resolveDrop, receiveDrop } from './windows-drag.ts'
import { type OpenCopy, withCopy, draggedItems, finderItem, uploadAt, download } from './apple-copy.ts'
import { type FileClipboard, type Selection, receiveClipboard, selectionCount } from './remote-files.ts'
import type { OfferFiles } from './deferred-files.ts'
import { readClipboardFiles } from './clipboard-files.cjs'
import { TransferError, uploadFiles } from './sftp.cjs'

const require = createRequire(import.meta.url)
type Destination = Pick<Device, 'name' | 'host' | 'username' | 'mode'>
type TransferState = Destination & {
  prefs: Partial<TransferSettings>
  cache?: Buffer | null
  closed: boolean
  retired: boolean
  busy?: boolean
  remember(next: TransferSettings): Promise<boolean>
  clear(): void
  retire(): void
  close(): void
}
type Services = Pick<typeof import('electron'), 'dialog' | 'clipboard' | 'nativeImage' | 'safeStorage' | 'ClipboardItem' | 'screen'> & {
  promptFiles?: typeof import('./file-dialog.cjs').promptFiles
  uploadFiles?: typeof uploadFiles
}

function hasCode(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}

export async function copyExclusive(source: string, folder: string, signal: AbortSignal,
  progress: (name: string, bytes: number, total: number) => void) {
  const stat = await fs.lstat(source)
  if (!stat.isFile()) throw Error('仅支持普通文件。')
  const { name, ext } = path.parse(source)
  for (let i = 0; i < 1000; i++) {
    signal.throwIfAborted()
    const filename = i ? name + ' (' + i + ')' + ext : name + ext
    const file = path.join(folder, filename)
    let out
    try { out = await fs.open(file, 'wx') }
    catch (err) { if (hasCode(err) && err.code === 'EEXIST') continue; throw err }
    try {
      const stream = createReadStream(source)
      let sent = 0, last = 0
      stream.on('data', chunk => {
        sent += chunk.length
        if (Date.now() - last > 120) { progress(filename, sent, stat.size); last = Date.now() }
      })
      await pipeline(stream, out.createWriteStream(), { signal })
      if (sent !== stat.size) throw Error('文件大小发生变化，请重试。')
      progress(filename, stat.size, stat.size)
      return filename
    } catch (err) {
      await out.close().catch(() => {})
      await fs.unlink(file).catch(() => {})
      throw err
    }
  }
  throw Error('目录中重名文件过多。')
}
export function imageNames(platform: NodeJS.Platform, mode: Device['mode']) {
  // Keep the existing Mac-side AppleScript compatible when both ends are Macs.
  const reverse = platform === 'darwin' && !mode.startsWith('ard')
  return reverse ? { out:'LinkDesk-Mac.png', incoming:'LinkDesk-Windows.png' }
    : { out:'LinkDesk-Windows.png', incoming:'LinkDesk-Mac.png' }
}
export async function publishPNG(folder: string, png: Buffer, confirm: (file: string) => Promise<boolean>, name = 'LinkDesk-Windows.png') {
  if (png.length > 64 * 1024 * 1024) throw Error('图片超过 64 MB，请改用文件传输。')
  const file = path.join(folder, name)
  try { await fs.writeFile(file, png, {flag:'wx'}); return true }
  catch (err) { if (!hasCode(err) || err.code !== 'EEXIST') throw err }
  if (!await confirm(file)) return false
  const temp = path.join(folder, '.LinkDesk-' + randomUUID() + '.png')
  await fs.writeFile(temp, png, {flag:'wx'})
  try { await fs.rename(temp, file) } finally { await fs.unlink(temp).catch(() => {}) }
  return true
}
// Only the main process holds file paths, host key pins and encrypted
// per-connection credentials. Both displays share the same destination.
export function transferSession({ name, host, username, mode }: Destination, preferences: TransferSettings | undefined,
  persist: (next: TransferSettings) => Promise<void>) {
  const state: TransferState = {
    name, host, username, mode, prefs:preferences || {}, closed:false, retired:false,
    async remember(next) {
      if (state.retired || state.closed) return false
      state.prefs = next
      try { await persist(next); return true } catch { return false }
    },
    clear() { state.cache?.fill(0); state.cache = null },
    // A file copy is independent of the gateway. Let the owner finish it
    // after declining a close, without changing a replacement's destination.
    retire() {
      state.retired = true
      if (!state.busy) state.close()
    },
    close() { state.closed = true; state.clear() }
  }
  return state
}

export function transfers(win: Electron.BrowserWindow, state: TransferState, api: Services = require('electron'),
  native?: { open:OpenCopy, packaged:boolean },
  remote?: { host:FileClipboard, open:OpenCopy, mode:()=>string, offer:OfferFiles,
    track?:(job:Promise<string[]>)=>void }) {
  const { dialog, clipboard, nativeImage, safeStorage, ClipboardItem } = api
  const { mode, host, name } = state
  const images = imageNames(process.platform, mode)
  let local: string | undefined
  let job: AbortController | null = null
  let drag: {token:string,finish:(point?:ReleasePoint) => void} | undefined
  let paste: { token:string, files:string[], version?:number } | null = null
  let expiration: NodeJS.Timeout | undefined
  const clearPaste = () => { clearTimeout(expiration); paste = null }
  let copied: {token:string, selection:Selection, version:number} | undefined
  let sequence = 0
  let published: string[] = []
  let waiting: AbortController | undefined
  // After a remote copy the previous local selection must never become an
  // upload, even before the remote offer arrives or if that copy fails.
  let remoteVersion: number | undefined
  const localVersion = () => remote?.host.clipboardVersion()
  const fromRemote = (version:number | undefined) => version !== undefined && version === remoteVersion
  const cancel = () => { ++sequence; copied = undefined; clearPaste(); waiting?.abort(); job?.abort() }
  const enabled = () => !!remote && remote.mode() !== 'off' && !win.isDestroyed() && !state.retired && !state.closed
  // Remember which files were already on the Mac when the desktop opened.
  // This read never starts a download or writes the controller clipboard.
  function primeRemote() {
    if (mode.startsWith('ard') && remote && enabled() && remote.mode() === 'auto') {
      void remote.host.clipboardFiles(0).catch(() => {})
    }
  }
  // Observe only a fresh offer following a copy shortcut. Text and empty
  // selections never start a transfer or reserve the progress UI.
  async function inspectRemote(pressed = Date.now(), menu = false) {
    const started = ++sequence
    copied = undefined
    if (!remote || !enabled() || !win.isFocused() || remote.mode() !== 'auto') return {}
    // The guest can answer the shortcut before Electron delivers this IPC.
    const now = Date.now()
    if (pressed > now || now - pressed > 2000) return {}
    const since = pressed
    let version = remote.host.clipboardVersion()
    // Selecting a different menu item must leave local file paste usable.
    if (!menu) {
      clearPaste()
      remoteVersion = version
    }
    let selection = await remote.host.clipboardFiles(since)
    if (!selection && mode.startsWith('ard') && started === sequence && enabled() && win.isFocused() && remote.mode() === 'auto') {
      const before = remote.host.clipboardVersion()
      selection = await remote.host.finderSelection(since)
      // The filename echo can land before or during the pathname query.
      // Never accept a second clipboard change or an unrelated text value.
      const after = remote.host.clipboardVersion()
      if (selection && after !== version && (before === version || before === after)) {
        const text = await clipboard.readText().catch(() => '')
        const names = text.normalize().split(/\r\n?|\n/)
        const urls = selection.urls()
        if (urls?.length && urls.length === names.length && urls.every((url,i) => {
          const leaf = path.posix.basename(finderItem(url).path).normalize()
          return leaf === names[i] || (!names[i].includes('.') && path.posix.parse(leaf).name === names[i])
        })) version = after
      }
    }
    if (started !== sequence || !selection?.current() || !enabled() || remote.mode() !== 'auto' ||
        version !== remote.host.clipboardVersion()) return {}
    copied = {token:randomUUID(),selection,version}
    return {token:copied.token}
  }
  function summary(): TransferTarget {
    const { folder, method, directory } = state.prefs
    return { folder, method, directory, cached:!state.retired && !!state.cache }
  }
  // Snapshot just the paths, on an explicit paste gesture. Changing the
  // clipboard while confirming must not change what gets transferred.
  async function inspectPaste() {
    const version = localVersion()
    if (fromRemote(version)) return {}
    const files = await readClipboardFiles(clipboard)
    if (version !== localVersion() || fromRemote(version) || (remote && !win.isFocused())) return {}
    // A local paste back into the source window still belongs to the guest.
    if (published.length && files.length === published.length && files.every((file,i) => file === published[i])) return {}
    if (!files.length || state.retired || state.closed || win.isDestroyed()) return {}
    clearPaste()
    paste = { token:randomUUID(), files, version }
    expiration = setTimeout(clearPaste, 10000)
    expiration.unref()
    return { token:paste.token }
  }
  async function choose(defaultPath: string | undefined, title: string, directory: boolean) {
    const result = await dialog.showOpenDialog(win, { title, defaultPath,
      properties: directory ? ['openDirectory', 'createDirectory'] : ['openFile','multiSelections'] })
    return result.canceled ? [] : result.filePaths
  }
  function progress(data: TransferProgress) {
    if (!win.isDestroyed()) win.webContents.send('file-progress', data)
  }
  function pasteState(message:string) {
    if (!win.isDestroyed()) win.webContents.send('file-paste-state',message)
  }

  async function offerClipboard(receiver:NonNullable<typeof remote>, selection:Selection,
    version:number, allowed:()=>boolean, control:AbortController) {
    const count = selectionCount(selection)
    if (!allowed() || !selection.current() || version !== localVersion()) throw Error('剪贴板已更改，请重新复制。')
    control.signal.throwIfAborted()
    const previous = waiting
    let registered = version
    let pendingFiles: string[] | undefined
    const valid = () => allowed() && selection.current() && !control.signal.aborted
    const clear = () => {
      if (waiting === control) waiting = undefined
      clearInterval(monitor)
      control.signal.removeEventListener('abort',abort)
    }
    const finish = (message:string) => {
      pendingFiles = undefined
      clear()
      job = null
      state.busy = false
      if (state.retired) state.close()
      pasteState(message)
    }
    const abort = () => {
      // A helper can exit between receiving the paths and publishing them.
      // If a download is still running its catch handles cleanup instead.
      if (pendingFiles) finish('剪贴板写入已中断，请重新复制。')
      else clear()
    }
    const monitor = setInterval(() => {
      if (!valid()) control.abort()
    },500).unref()
    control.signal.addEventListener('abort',abort,{once:true})
    async function render() {
      if (!valid() || registered !== localVersion() || job || state.busy) throw Error('复制已失效，请重新复制。')
      job = control
      state.busy = true
      pasteState('')
      try {
        const files = await receiveClipboard(selection,receiver.host,()=>registered,
          receiver.open,control.signal,progress,allowed)
        control.signal.throwIfAborted()
        pendingFiles = files
        return files
      } catch (error) {
        finish(control.signal.aborted ? '已取消接收' : '接收失败，请重新复制后再粘贴。')
        throw error
      }
    }
    try {
      registered = await receiver.offer(version,count,control,()=>{
        const task = render()
        receiver.track?.(task)
        return task
      },finalVersion=>{
        if (!pendingFiles || control.signal.aborted) return
        if (!valid() || finalVersion !== localVersion()) {
          finish('剪贴板已更改，请重新复制。')
          return
        }
        published = pendingFiles
        registered = remoteVersion = finalVersion
        finish('已接收远端文件（' + count + ' 项）')
      })
      // Let the new owner replace the previous one. Destroying the old
      // window first can change the Windows clipboard sequence number.
      previous?.abort()
      control.signal.throwIfAborted()
      waiting = control
      remoteVersion = registered
      return {message:'已复制 ' + count + ' 项，请在本机文件夹粘贴'}
    } catch (error) {
      clear()
      throw error
    }
  }
  const ask = async (message: string, detail: string, yes: string) => (await dialog.showMessageBox(win, {
    type:'question',message,detail,buttons:['取消',yes],defaultId:0,cancelId:0,noLink:true
  })).response === 1

  async function batchSize(paths:string[], signal:AbortSignal) {
    let bytes = 0
    for (const file of paths) {
      signal.throwIfAborted()
      if (typeof file !== 'string' || !path.isAbsolute(file)) throw Error('无法读取本机文件。')
      const stat = await fs.lstat(file).catch(() => null)
      if (!stat) throw Error('文件已移动或无法读取，请重新选择。')
      if (!stat.isFile()) throw Error('请选择文件。要发送文件夹，请先压缩成 ZIP。')
      bytes += stat.size
    }
    return bytes
  }

  async function copy(paths: string[], destination: string, signal: AbortSignal, knownSize?:number) {
    const dest = await fs.stat(destination).catch(() => null)
    if (!dest?.isDirectory()) throw Error('目录不可用，请检查共享连接或重新选择。')
    const batchTotal = knownSize ?? await batchSize(paths,signal)
    progress({ name:'正在复制', index:0, count:paths.length, bytes:0, total:1, batchTotal })
    let last
    for (const [index, file] of paths.entries()) {
      last = await copyExclusive(file, destination, signal, (name, bytes, total) =>
        progress({ name, index, count: paths.length, bytes, total, batchTotal }))
    }
    return paths.length === 1 ? last : paths.length + ' 个文件'
  }

  async function send(paths: string[], signal: AbortSignal, stillCurrent = () => true) {
    if (!paths.length) return summary()
    const bytes = await batchSize(paths,signal)
    const prefs = state.prefs
    const canRemember = await safeStorage.isAsyncEncryptionAvailable().catch(() => false)
    signal.throwIfAborted()
    if (!stillCurrent()) return {}
    const prompt: typeof import('./file-dialog.cjs').promptFiles = api.promptFiles || require('./file-dialog.cjs').promptFiles
    const choice = await prompt(win, {
      name, host, mode, files:paths.map(file => path.basename(file)), bytes,
      method:prefs.method || 'sftp', folder:prefs.folder || '',
      username:prefs.username || state.username || '', port:prefs.port || 22,
      directory:prefs.directory || 'Downloads', canRemember, cached:canRemember && !!state.cache
    },signal)
    if (!choice) return summary()
    signal.throwIfAborted()
    let message: string, next: TransferSettings
    if (choice.method === 'shared') {
      if (!path.isAbsolute(choice.folder)) throw Error('请先选择共享目录。')
      const result = await copy(paths, choice.folder, signal, bytes)
      message = '已复制到共享目录 · ' + result
      next = { ...prefs, folder:choice.folder, method:'shared' }
    } else if (choice.method === 'sftp') {
      progress({ name:'正在连接 ' + host, index:0, count:paths.length, bytes:0, total:1, batchTotal:bytes })
      const { username, port, directory, remember } = choice
      const same = prefs.port === port && prefs.username === username
      const previous = prefs.port === port ? prefs.fingerprint : null
      let password = choice.password, fingerprint: string | undefined, mismatch = false, declined = false
      let sealed: Buffer | undefined
      choice.password = ''
      try {
        if (!password && same && canRemember && state.cache) {
          try { password = (await safeStorage.decryptStringAsync(state.cache)).result }
          catch { state.clear(); throw Error('会话密码不可用，请重新输入。') }
        }
        if (!password) throw Error('请输入文件传输账户的密码。')
        state.clear()
        if (remember && canRemember) {
          try { sealed = await safeStorage.encryptStringAsync(password) }
          catch { throw Error('无法加密会话密码，请取消记住密码后重试。') }
        }
        signal.throwIfAborted()
        const upload = api.uploadFiles ?? uploadFiles
        const { names } = await upload({
          host, port, username, password, directory, files:paths, signal, onProgress:data => progress({ ...data, batchTotal:bytes }),
          async confirmHost(key) {
            if (signal.aborted || state.closed) return false
            if (previous && key !== previous) { mismatch = true; return false }
            if (!previous && !await ask('首次连接文件服务，请核对主机指纹',
              name + ' · ' + host + '  端口 ' + port + '\n\n' + key +
              '\n\n请与远端设备上的 SSH 主机指纹核对。确认后才会发送密码和文件。','指纹一致，发送')) {
              declined = true
              return false
            }
            fingerprint = key
            return !signal.aborted && !state.closed
          }
        })
        if (!fingerprint) throw Error('无法确认文件服务身份。')
        next = { ...prefs, method:'sftp', username, port, directory, fingerprint }
        if (!state.retired && !state.closed && !signal.aborted) { state.cache = sealed; sealed = undefined }
        message = '已发送到 ' + host + ' · ' + (directory === '.' ? '主目录' : directory) +
          ' · ' + (names.length === 1 ? names[0] : names.length + ' 个文件')
      } catch (error) {
        if (mismatch) throw Error('文件服务主机指纹已变更，已停止发送。请核实设备身份。')
        if (declined) return { ...summary(), message:'已取消发送' }
        throw error
      } finally { password = ''; sealed?.fill(0) }
    } else throw Error('请选择发送方式。')
    if (!await state.remember(next)) message += '，本次未能记住目标'
    return { ...summary(), message }
  }

  async function action(request: FileRequest): ReturnType<ViewerApi['files']> {
    const { type, files, token } = request
    if (request.type === 'dragEnd') {
      if (drag && request.token === drag.token) drag.finish(request.point)
      return {}
    }
    if (type === 'cancel') { cancel(); return {} }
    if (job || state.busy) throw Error('此设备正在传输，请稍候。')
    if (state.retired || state.closed) throw Error('会话已结束。')
    if (type === 'forget') { state.clear(); return { ...summary(), message:'已清除本次文件传输密码' } }
    const control = new AbortController()
    const { signal } = control
    job = control
    state.busy = true
    try {
      if (type === 'copyRemote') {
        if (!remote || !enabled()) throw Error('当前会话无法接收剪贴板文件。')
        const allowed = () => enabled() && (!token || remote.mode() === 'auto')
        const pending = copied
        copied = undefined
        ++sequence
        if (token && (token !== pending?.token || !allowed())) return {}
        if (!token && !win.isFocused()) return {}
        const version = token && pending ? pending.version : remote.host.clipboardVersion()
        let selection = token ? pending?.selection : await remote.host.clipboardFiles(0)
        if (!selection && !token && mode.startsWith('ard') && allowed() && win.isFocused() &&
            !signal.aborted && remote.host.clipboardVersion() === version) {
          selection = await remote.host.finderSelection(0)
        }
        if (!selection) throw Error(mode.startsWith('ard') ?
          '未能核对访达文件名和完整路径。请在访达拷贝文件，保持选中后再点取回。' :
          '请先在远端复制文件，并确认连接允许文件传输。')
        clearPaste()
        return await offerClipboard(remote,selection,version,allowed,control)
      }
      if (request.type === 'dragOut') {
        if (!native || !win.isFocused()) return {}
        // Capture mouse-up even if the native offer is still being claimed.
        const release = Promise.withResolvers<ReleasePoint|undefined>()
        let ended = false
        const finish = (point?:ReleasePoint) => { ended = true; release.resolve(point) }
        drag = {token:request.token,finish}
        const stop = () => finish()
        const timer = setTimeout(stop,60000)
        signal.addEventListener('abort',stop,{once:true})
        try {
          // The Finder notification may still be in flight when a fast
          // gesture crosses the edge. Never retry into the next press.
          const open:OpenCopy = async (id,upload) => {
            let port = await native.open(id,upload)
            for (let i=0; !port && !ended && i<4; i++) {
              await new Promise(resolve => setTimeout(resolve,35))
              if (ended || !win.isFocused() || state.retired) break
              port = await native.open(id,upload)
            }
            return port
          }
          const message = await withCopy(open,false,signal,progress,async job => {
            const offer = job.port.takeOffer()
            const items = offer ? draggedItems(offer) : []
            if (!items.length || !win.isFocused()) return ''
            win.webContents.send('file-drag-start')
            if (items.length !== 1) throw Error('请一次拖出一个文件或文件夹。')
            const point = await release.promise
            signal.throwIfAborted()
            if (!point || !win.isFocused() || state.retired) return '已取消拖放'
            const target = await resolveDrop(native.packaged,signal,api.screen.dipToScreenPoint(point))
            if (state.retired || win.isDestroyed()) return '已取消拖放'
            const saved = await receiveDrop(target,signal,folder => {
              win.webContents.send('notice','正在从 Mac 接收到 ' + target)
              return download(job,items[0].path,folder)
            })
            return '已保存到 ' + saved
          })
          return message ? { ...summary(), message } : {}
        } finally {
          clearTimeout(timer)
          signal.removeEventListener('abort',stop)
          drag = undefined
        }
      }
      if (type === 'drop' && native && request.point && files.length === 1) {
        const [file] = files, at = request.point
        if (!path.isAbsolute(file)) throw Error('无法读取本机文件。')
        const base = path.basename(file)
        const result = await withCopy(native.open, true, signal, progress, async job => {
          const { response } = await dialog.showMessageBox(win, {
            type:'question', message:'将“' + base + '”发送到 ' + name + '？',
            detail:host + '\n通过屏幕共享复制到访达落点（实验功能）。文件夹将包含所有子项。',
            buttons:['取消','发送到访达落点','其他方式'], defaultId:0, cancelId:0, noLink:true
          })
          signal.throwIfAborted()
          if (response === 2) return null
          if (response !== 1) return summary()
          await uploadAt(job,files,at,() => !state.retired && !state.closed)
          return { ...summary(), message:'已发送到 Mac · ' + base }
        })
        if (result) return result
      }
      // Never require a destination before we have actual source files.
      if (type === 'send') return await send(await choose(undefined,'选择要发送的文件',false), signal)
      if (type === 'drop' && Array.isArray(files)) return await send(files, signal)
      if (type === 'paste') {
        const version = localVersion()
        const snapshot = paste
        clearPaste()
        const current = () => !remote || (enabled() && win.isFocused() && version === localVersion() && !fromRemote(version))
        if (!current() || (token && remote && version !== snapshot?.version)) {
          return token ? {} : {message:'请先在本机复制要发送的文件。接收远端文件后，请在本机文件夹粘贴。'}
        }
        const paths = token ? (token === snapshot?.token ? snapshot.files : []) :
          await readClipboardFiles(clipboard)
        if (!current()) return {}
        if (published.length && paths.length === published.length && paths.every((file,i) => file === published[i])) {
          return {message:'文件已在本机剪贴板，请到本机文件夹粘贴'}
        }
        if (!paths.length) throw Error('请先在本机复制一个或多个文件。')
        // Windows to Finder uses the same Screen Sharing port as an actual
        // drop. Never open the SFTP picker if Finder cannot accept the paste.
        if (mode.startsWith('ard') && (native || process.platform === 'win32')) {
          if (!native || !remote) throw Error('请在屏幕共享主窗口粘贴文件。')
          const at = request.point
          if (!at) throw Error('请先单击远端访达目标文件夹的空白处，再按 Ctrl+V。')
          progress({name:'正在确认访达目标文件夹',index:0,count:1,bytes:0,total:0,batchTotal:null})
          const result = await withCopy(native.open,true,signal,progress,job => uploadAt(job,paths,at,current))
          if (!result) throw Error('当前屏幕共享连接无法传文件，请检查 Mac 的文件传输权限。')
          return {message:'已粘贴到 Mac · ' + result}
        }
        return await send(paths, signal, current)
      }
      if (!['folder','receive','imageOut','imageIn'].includes(type)) throw Error('未知操作。')
      let folder = state.prefs.folder
      if (type === 'folder' || !folder) {
        const [selected] = await choose(folder, '选择远端已映射的共享目录或同步目录', true)
        if (!selected) return summary()
        signal.throwIfAborted()
        folder = selected
        const method = type === 'folder' ? 'shared' : state.prefs.method || 'shared'
        const saved = await state.remember({ ...state.prefs, folder, method })
        if (type === 'folder') return { ...summary(), message:saved ? '已选择共享目录' : '仅在本次会话中使用此目录' }
      }
      if (type === 'imageOut') {
        const item = (await clipboard.read()).find(item => item.types.includes('image/png'))
        if (!item) throw Error('本机剪贴板里没有图片。')
        const blob = await item.getType('image/png')
        if (blob.size > 64 * 1024 * 1024) throw Error('图片超过 64 MB，请改用文件传输。')
        const saved = await publishPNG(folder, Buffer.from(await blob.arrayBuffer()), file => ask('替换已有图片？',file,'替换'), images.out)
        return { ...summary(), message: saved ? '已发布 ' + images.out : '已取消' }
      }
      if (type === 'imageIn') {
        const file = path.join(folder, images.incoming)
        const stat = await fs.lstat(file)
        if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw Error('请选择小于 64 MB 的图片。')
        const image = nativeImage.createFromBuffer(await fs.readFile(file))
        if (image.isEmpty()) throw Error('无法读取共享目录中的 ' + images.incoming + '。')
        await clipboard.write([new ClipboardItem({'image/png':new Blob([Uint8Array.from(image.toPNG())],{type:'image/png'})})])
        return { ...summary(), message:'已复制远端图片到本机剪贴板' }
      }
      const paths = await choose(folder,'从共享目录选择要接收的文件',false)
      if (!paths.length) return summary()
      const [selected] = await choose(local, '选择本机保存目录', true)
      if (!selected) return summary()
      local = selected
      const result = await copy(paths,local,signal)
      return { ...summary(), message:'已接收 ' + result }
    } catch (err) {
      if (signal.aborted) return { ...summary(), message:type === 'copyRemote' ? '已取消接收，未写入剪贴板' : '已取消，已完成文件保留' }
      // Only our SFTP adapter supplies user-facing messages for coded errors.
      if (err instanceof TransferError) throw err
      if (hasCode(err) && err.code) throw Error('文件操作失败，请检查目录权限、空间和网络连接。')
      throw err
    } finally {
      job = null
      state.busy = false
      if (state.retired) state.close()
    }
  }
  return { action, cancel, inspectPaste, inspectRemote, primeRemote, summary, busy: () => !!job }
}
