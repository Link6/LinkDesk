const { ipcMain } = require('electron')
const { pathToFileURL } = require('node:url')
const { wake } = require('../connection/network.cjs')
const mac = process.platform === 'darwin'

function registerActions({ home, page, scan, store, vault, windows, sessions, devices, updates }) {
  const { setOptions, status, tabs, switchTo, deviceAction } = sessions
  const { snapshot, update, testPing, saveOffline } = devices
  const { mini, secondDisplay } = windows
  function handle(name, handler, remote = false) {
    ipcMain.handle(name, async (event, value) => {
      const entry = remote ? windows.get(event.sender.id) : null
      const win = remote ? entry?.win : home
      if (!win || win.isDestroyed() || event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame) throw Error('无效窗口。')
      const url = event.senderFrame.url
      if (remote ? new URL(url).origin !== entry.c.engine.origin : url !== pathToFileURL(page).href) throw Error('无效页面。')
      try { return (await handler(value, entry)) ?? {} }
      catch (err) { return { error: err.message } }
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
  handle('forget-password', async id => {
    if (!store.value.recent.some(item => item.id === id)) throw Error('找不到设备。')
    await vault.forget(id)
    update()
  })
  handle('clear-passwords', async () => {
    await vault.clear()
    update()
  })
  for (const action of ['favorite', 'forget']) {
    handle(action, id => devices.edit(id, action))
  }
  handle('settings', devices.settings)
  handle('save-device', input => deviceAction(input, saveOffline))
  handle('connect', input => deviceAction(input))
  handle('viewer-init', (_, { c, secondary, win, files }) => ({
    transfer:files.summary(),
    ...c.active, ...c.options, secondary, backup: c.backup, ping: c.monitor.snapshot(), sessions: tabs(),
    platform: process.platform, nativeFull: mac && win.isFullScreen(),
    input: { ...c.input, mode: c.options.keyMode }, windows: process.platform === 'win32'
  }), true)
  handle('viewer-smart-keys', (enabled, { c }) => setOptions(c, { keyMode: enabled ? (c.input?.mode && c.input.mode !== 'native' ? c.input.mode : 'office') : 'native' }), true)
  handle('viewer-input', (input, { c }) => setOptions(c, { keyMode: input.mode }, input), true)
  handle('viewer-settings', (patch, { c }) => setOptions(c, patch), true)
  handle('viewer-status', status, true)
  handle('viewer-switch', switchTo, true)
  handle('viewer-display', (n, { c, secondary }) => { if (n === 2 && !secondary) return secondDisplay(c) }, true)
  if (mac) {
    handle('viewer-exit-fullscreen', (_, { win }) => { if (win.isFullScreen()) win.setFullScreen(false) }, true)
  }
  // Restore native shortcuts whenever local UI receives focus.
  handle('viewer-remote-focus', (remote, { win, modifiers }) => {
    win.webContents.setIgnoreMenuShortcuts(remote === true)
    modifiers?.(remote === true)
  }, true)
  handle('viewer-mini', (enabled, entry) => mini(entry, !!enabled), true)
  handle('viewer-draft', (value, entry) => { entry.draft = value === true }, true)
  handle('viewer-clipboard-files', (_, entry) => {
    if (entry.c.options.clipboard === 'off' || !entry.win.isFocused()) return {}
    return entry.files.inspectPaste()
  }, true)
  handle('viewer-files', async (data, entry) => {
    if (entry.c.options.clipboard === 'off' && ['paste','imageIn','imageOut'].includes(data.type)) {
      throw Error('剪贴板已关闭，请使用「发送文件」。')
    }
    const result = await entry.files.action(data)
    for (const other of windows.entries()) {
      if (entry.c === other.c && other !== entry && !other.win.isDestroyed()) {
        other.win.webContents.send('file-target',other.files.summary())
      }
    }
    return result
  }, true)
  handle('viewer-time', async (_, { c }) => ({ ping: await c.monitor.check() }), true)
  handle('viewer-close', (_, { win }) => win.close(), true)
}

module.exports = { registerActions }
