const root = require('../../root.cjs')
const { BrowserWindow, dialog, screen, session } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const page = path.join(root, 'frontend/file-dialog.html')
const pageURL = pathToFileURL(page).href
const directories = new Set(['Downloads', 'Desktop', '.'])

// Keep the prompt separate from both the home page and the remote session.
// The partition is in memory and has no access to the network or downloads.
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

async function promptFiles(parent, details, signal) {
  if (signal?.aborted || parent.isDestroyed()) return null
  // Explicit allowlist. The renderer never receives previously stored passwords,
  // the full paths of selected files or an entire connection profile.
  const { name, host, mode, files, bytes, method, username, port, directory, cached, canRemember } = details
  const info = {
    name, host, mode, files, bytes, method,
    username: (username || '').trim(), port: Number(port) || 22,
    directory: directories.has(directory) ? directory : 'Downloads',
    cached: !!cached, canRemember: !!canRemember
  }
  let folder = details.folder || ''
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
  for (const event of ['will-navigate', 'will-frame-navigate', 'will-attach-webview']) {
    web.on(event, e => e.preventDefault())
  }
  return new Promise((resolve, reject) => {
    let done = false, choosing = false
    function ownFrame(event) {
      return !done && !web.isDestroyed() && event.sender === web &&
        event.senderFrame === web.mainFrame && event.senderFrame?.url === pageURL
    }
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
    function answer(event, result) {
      if (!ownFrame(event)) return
      if (!result) return cancel()
      if (choosing) return
      // The only possible destination is the original device's saved folder or
      // one chosen in the native dialog. Never accept a path from a renderer.
      if (result.method === 'shared' && folder) return finish({ method: 'shared', folder })
      if (result.method !== 'sftp') return
      const { username, port, directory, password, remember } = result
      if (typeof username !== 'string' || !username.trim() || /[\x00-\x1f]/.test(username) ||
          !Number.isInteger(port) || port < 1 || port > 65535 || !directories.has(directory) ||
          typeof password !== 'string') return
      const reuse = info.cached && username.trim() === info.username && port === info.port
      if (!password && !reuse) return
      finish({ method: 'sftp', username: username.trim(), port, directory, password,
        remember: info.canRemember && remember === true })
    }
    web.ipc.handle('files:info', event => ownFrame(event) ? { ...info, folder } : null)
    web.ipc.handle('files:choose', async event => {
      if (!ownFrame(event) || choosing) return null
      choosing = true
      try {
        const selection = await dialog.showOpenDialog(win, {
          title: '选择双方已共享或同步的目录', defaultPath: folder || undefined,
          properties: ['openDirectory', 'createDirectory']
        })
        if (done || selection.canceled || !selection.filePaths.length) return null
        folder = selection.filePaths[0]
        return folder
      } catch {
        throw Error('无法打开目录选择窗口。')
      } finally { choosing = false }
    })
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
