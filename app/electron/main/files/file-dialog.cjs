// @ts-check
/** @import { FileDialogAnswer, FileDialogDetails } from '../../../../contracts/file-dialog.ts' */
/** @typedef {Extract<FileDialogAnswer, { method: 'sftp' }> | { method: 'shared', folder: string } | null} FileChoice */
const root = require('../../root.cjs')
const { BrowserWindow, dialog, screen, session } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { fileDetails } = require('../ipc/replies.ts')

const page = path.join(root, 'frontend/file-dialog.html')
const pageURL = pathToFileURL(page).href
/** @param {unknown} value @returns {value is FileDialogDetails['directory']} */
function isDirectory(value) {
  return value === 'Downloads' || value === 'Desktop' || value === '.'
}

// Keep the prompt separate from both the home page and the remote session.
// The partition is in memory and has no access to the network or downloads.
/** @type {Electron.Session | undefined} */
let local
function dialogSession() {
  if (local) return local
  const only = new Set([pageURL, ...['frontend/dist/file-dialog.js', 'frontend/assets/brand.svg', 'frontend/styles/file-dialog.css'].map(file =>
    pathToFileURL(path.join(root, file)).href)])
  local = session.fromPartition('linkdesk-file-dialog')
  local.webRequest.onBeforeRequest(({ url }, reply) => reply({ cancel: !only.has(url) }))
  local.setPermissionCheckHandler(() => false)
  local.setPermissionRequestHandler((_web, _permission, reply) => reply(false))
  local.setDevicePermissionHandler(() => false)
  local.setDisplayMediaRequestHandler((_request, reply) => reply(null))
  local.on('will-download', event => event.preventDefault())
  return local
}

/**
 * @param {Electron.BrowserWindow} parent
 * @param {Pick<FileDialogDetails, 'name' | 'host' | 'mode' | 'files' | 'bytes'> & Partial<FileDialogDetails>} details
 * @param {AbortSignal} [signal]
 * @returns {Promise<FileChoice>}
 */
async function promptFiles(parent, details, signal) {
  if (signal?.aborted || parent.isDestroyed()) return null
  // Explicit allowlist. The renderer never receives previously stored passwords,
  // the full paths of selected files or an entire connection profile.
  const { name, host, mode, files, bytes, method, username, port, directory, cached, canRemember } = details
  /** @satisfies {Omit<FileDialogDetails, 'folder'>} */
  const info = {
    name, host, mode, files, bytes, method: method || 'sftp',
    username: (username || '').trim(), port: Number(port) || 22,
    directory: isDirectory(directory) ? directory : 'Downloads',
    cached: !!cached, canRemember: !!canRemember
  }
  let folder = details.folder || ''
  if (!fileDetails({ ...info, folder })) throw Error('无法读取文件发送设置，请重试。')
  const area = screen.getDisplayMatching(parent.getBounds()).workAreaSize
  const win = new BrowserWindow({
    parent, modal: true, show: false, frame: false, resizable: false,
    minimizable: false, maximizable: false, fullscreenable: false,
    title: '发送文件 · LinkDesk', backgroundColor: '#edf6ff',
    width: Math.min(514, area.width), height: Math.min(564, area.height),
    webPreferences: {
      session: dialogSession(), preload: path.join(root, 'electron/preload/file-dialog.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
      devTools: false, spellcheck: false
    }
  })
  const web = win.webContents
  web.setWindowOpenHandler(() => ({ action: 'deny' }))
  /** @param {Electron.Event} event */
  const prevent = event => event.preventDefault()
  web.on('will-navigate', prevent)
  web.on('will-frame-navigate', prevent)
  web.on('will-attach-webview', prevent)
  return new Promise((resolve, reject) => {
    let done = false, choosing = false
    /** @param {Electron.IpcMainEvent | Electron.IpcMainInvokeEvent} event */
    function ownFrame(event) {
      return !done && !web.isDestroyed() && event.sender === web &&
        event.senderFrame === web.mainFrame && event.senderFrame?.url === pageURL
    }
    /** @param {FileChoice} value @param {Error} [error] */
    function finish(value, error) {
      if (done) return
      done = true
      signal?.removeEventListener('abort', cancel)
      parent.removeListener('closed', cancel)
      win.removeListener('closed', cancel)
      if (!web.isDestroyed()) {
        web.ipc.removeHandler('files:info')
        web.ipc.removeHandler('files:choose')
        web.ipc.removeListener('files:answer', answer)
        web.removeListener('render-process-gone', failed)
      }
      if (!win.isDestroyed()) win.destroy()
      if (error) reject(error)
      else resolve(value)
    }
    function cancel() { finish(null) }
    function failed() { finish(null, Error('无法打开文件发送窗口，请重新打开会话。')) }
    /** @param {Electron.IpcMainEvent} event @param {...unknown} args */
    function answer(event, ...args) {
      if (!ownFrame(event) || args.length !== 1) return
      const [value] = args
      if (value === null) return cancel()
      if (choosing || typeof value !== 'object' || Array.isArray(value)) return
      const result = /** @type {Record<string, unknown>} */ (value)
      // The only possible destination is the original device's saved folder or
      // one chosen in the native dialog. Never accept a path from a renderer.
      if (result.method === 'shared' && folder && Object.keys(result).length === 1) {
        return finish({ method: 'shared', folder })
      }
      if (result.method !== 'sftp') return
      const { username, port, directory, password, remember } = result
      if (typeof username !== 'string' || !username.trim() || /[\x00-\x1f]/.test(username) ||
          typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 ||
          !isDirectory(directory) ||
          typeof password !== 'string' || typeof remember !== 'boolean') return
      const reuse = info.cached && username.trim() === info.username && port === info.port
      if (!password && !reuse) return
      finish({ method: 'sftp', username: username.trim(), port, directory, password,
        remember: info.canRemember && remember === true })
    }
    /** @param {Electron.IpcMainInvokeEvent} event @param {...unknown} args @returns {FileDialogDetails | null} */
    function detailsFor(event, ...args) {
      return ownFrame(event) && !args.length ? { ...info, folder } : null
    }
    /** @param {Electron.IpcMainInvokeEvent} event @param {...unknown} args @returns {Promise<string | null>} */
    async function choose(event, ...args) {
      if (!ownFrame(event) || args.length || choosing) return null
      choosing = true
      try {
        const selection = await dialog.showOpenDialog(win, {
          title: '选择双方已共享或同步的目录', defaultPath: folder || undefined,
          properties: ['openDirectory', 'createDirectory']
        })
        if (done || selection.canceled || typeof selection.filePaths[0] !== 'string') return null
        folder = selection.filePaths[0]
        return folder
      } catch {
        throw Error('无法打开目录选择窗口。')
      } finally { choosing = false }
    }
    web.ipc.handle('files:info', detailsFor)
    web.ipc.handle('files:choose', choose)
    web.ipc.on('files:answer', answer)
    signal?.addEventListener('abort', cancel, { once: true })
    parent.once('closed', cancel)
    win.once('closed', cancel)
    web.once('render-process-gone', failed)
    win.loadFile(page).then(() => {
      if (!done) win.show()
    }).catch(failed)
  })
}

module.exports = { promptFiles }
