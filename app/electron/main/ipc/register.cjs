const { ipcMain } = require('electron')
const { pathToFileURL } = require('node:url')
const { desktopFeatures } = require('../connection/runtime.cjs')
const { wake } = require('../connection/network.cjs')
const { accepts, failure } = require('./requests.ts')

function registerActions({ features = desktopFeatures(process.platform), home, page, scan, windows, sessions, devices, updates, report }, registry = ipcMain) {
  const { platform, windows: isWindows, nativeFullScreen } = features
  const { setOptions, status, tabs, switchTo, deviceAction } = sessions
  const { snapshot, testPing, saveOffline } = devices
  const { mini, secondDisplay } = windows
  function handle(name, handler) {
    const remote = name.startsWith('viewer-')
    registry.handle(name, async (event, ...args) => {
      const entry = remote ? windows.get(event.sender.id) : null
      const win = remote ? entry?.win : home
      if (!win || win.isDestroyed() || event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame) throw Error('无效窗口。')
      const url = event.senderFrame.url
      if (remote ? new URL(url).origin !== entry.c.engine.origin : url !== pathToFileURL(page).href) throw Error('无效页面。')
      if (!accepts(name, args)) {
        report?.(name, 'INVALID_REQUEST')
        return { code:'INVALID_REQUEST', error:'请求参数无效，请重试。' }
      }
      try { return (await handler(args[0], entry)) ?? {} }
      catch (err) {
        const result = failure(name, err)
        report?.(name, result.code)
        return result
      }
    })
  }
  handle('snapshot', snapshot)
  handle('refresh', () => scan())
  handle('focus-viewer', switchTo)
  handle('wake', wake)
  handle('test-ping', testPing)
  if (updates) {
    handle('check-update', choose => updates.check(choose === true))
    handle('install-update', () => updates.install())
  }
  handle('forget-password', devices.forgetPassword)
  handle('clear-passwords', devices.clearPasswords)
  for (const action of ['favorite', 'forget']) {
    handle(action, id => devices.edit(id, action))
  }
  handle('settings', devices.settings)
  handle('save-device', input => deviceAction(input, saveOffline))
  handle('connect', input => deviceAction(input))
  handle('viewer-init', (_, { c, secondary, win, files }) => ({
    transfer:files.summary(),
    ...c.active, ...c.options, secondary, backup: c.backup, ping: c.monitor.snapshot(), sessions: tabs(),
    platform, nativeFull: nativeFullScreen && win.isFullScreen(),
    input: { ...c.input, mode: c.options.keyMode }, windows: isWindows
  }))
  handle('viewer-smart-keys', (enabled, { c }) => setOptions(c, { keyMode: enabled ? (c.input?.mode && c.input.mode !== 'native' ? c.input.mode : 'office') : 'native' }))
  handle('viewer-input', (input, { c }) => setOptions(c, { keyMode: input.mode }, input))
  handle('viewer-settings', (patch, { c }) => setOptions(c, patch))
  handle('viewer-status', status)
  handle('viewer-switch', switchTo)
  handle('viewer-display', (n, { c, secondary }) => { if (n === 2 && !secondary) return secondDisplay(c) })
  if (nativeFullScreen) {
    handle('viewer-exit-fullscreen', (_, { win }) => { if (win.isFullScreen()) win.setFullScreen(false) })
  }
  // Restore native shortcuts whenever local UI receives focus.
  handle('viewer-remote-focus', (remote, { win, modifiers }) => {
    win.webContents.setIgnoreMenuShortcuts(remote === true)
    modifiers?.(remote === true)
  })
  handle('viewer-mini', (enabled, entry) => mini(entry, !!enabled))
  handle('viewer-draft', (value, entry) => { entry.draft = value === true })
  handle('viewer-clipboard-files', (_, entry) => {
    if (entry.c.options.clipboard === 'off' || !entry.win.isFocused()) return {}
    return entry.files.inspectPaste()
  })
  handle('viewer-files', (data, entry) => {
    if (entry.c.options.clipboard === 'off' && ['paste','imageIn','imageOut'].includes(data.type)) {
      throw Error('剪贴板已关闭，请使用「发送文件」。')
    }
    return windows.fileAction(entry, data)
  })
  handle('viewer-time', async (_, { c }) => ({ ping: await c.monitor.check() }))
  handle('viewer-close', (_, { win }) => win.close())
}

module.exports = { registerActions }
