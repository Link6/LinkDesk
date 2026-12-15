const { BrowserWindow, app, dialog, screen, session } = require('electron')
const { randomUUID } = require('node:crypto')
const { productName } = require('../../../package.json')
const { fitBounds } = require('./window-placement.cjs')
const { restrictSession } = require('../connection/client.cjs')
const { transfers } = require('../files/transfer.cjs')
const mac = process.platform === 'darwin'

function createWindowManager({ caption, viewerPreload, notify, isQuitting }) {
  const windows = new Map()

  async function open(c, onClosed) {
    const { engine } = c
    c.isolated = session.fromPartition('remote-' + randomUUID())
    restrictSession(c.isolated, engine.origin)
    await c.isolated.cookies.set({ url: engine.origin, name: 'zdesk_session', value: engine.cookie,
      httpOnly: true, sameSite: 'strict', path: '/' })
    engine.cookie = ''
    if (isQuitting()) throw Error('应用正在关闭。')
    return makeWindow(c, false, onClosed)
  }

  async function show(entry) {
    const { win, c: { options, engine } } = entry
    await win.loadURL(engine.origin)
    if (isQuitting() || win.isDestroyed()) throw Error('远程窗口已关闭。')
    if (options.fullscreen && !options.mini) win.maximize()
    win.show()
    if (options.mini) await mini(entry, true)
  }

  function cancel(c) {
    for (const entry of windows.values()) if (entry.c === c) entry.files.cancel()
    if (c.second && !c.second.isDestroyed()) c.second.destroy()
  }

  function broadcast(list) {
    for (const { win } of windows.values()) if (!win.isDestroyed()) win.webContents.send('sessions', list)
  }

  function unfinished() {
    return [...windows.values()].some(entry => entry.draft || entry.files.busy())
  }

  function focus(win) {
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  async function mini(entry, enable) {
    const { win } = entry
    if (enable === !!entry.restore) return { mini: enable }
    if (win.isFullScreen()) throw Error('请先退出全屏。')
    if (enable) {
      const area = screen.getDisplayMatching(win.getBounds()).workArea
      entry.restore = { bounds: win.getNormalBounds(), maximized: win.isMaximized() }
      if (win.isMaximized()) win.unmaximize()
      if (mac) win.setFullScreenable(false)
      win.setMinimumSize(360, 230)
      win.setBounds({ x: area.x + Math.max(0, area.width - 534), y: area.y + Math.max(0, area.height - 352), width: 510, height: 328 })
      // On Windows the size change may still be completing when Electron
      // processes the first z-order request. Verify the actual window style.
      focus(win)
      for (const delay of [0, 120, 240]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay))
        if (win.isDestroyed() || !entry.restore) return { mini:false }
        if (win.isAlwaysOnTop()) break
        win.setAlwaysOnTop(true, 'floating')
      }
      if (!win.isAlwaysOnTop()) return { mini:true, warning:'已切换小窗，系统未允许置顶' }
    } else {
      const { bounds, maximized } = entry.restore
      entry.restore = null
      win.setAlwaysOnTop(false)
      if (mac) win.setFullScreenable(true)
      win.setMinimumSize(760, 570)
      win.setBounds(fitBounds(bounds, screen.getAllDisplays(), screen.getPrimaryDisplay()))
      if (maximized) win.maximize()
    }
    return { mini: enable }
  }

  // Keep unfinished text in the isolated renderer. The main process only
  // knows whether there is work to protect when a window is about to close.
  function protectClose(entry, event) {
    const { c, secondary, win } = entry
    if (isQuitting() || entry.confirmed || win.webContents.isCrashed()) return
    const affected = secondary ? [entry] : [...windows.values()].filter(item => item.c === c)
    const draft = affected.some(item => item.draft)
    const busy = affected.some(item => item.files.busy())
    if (!draft && !busy) return
    event.preventDefault()
    if (entry.reviewing) return
    entry.reviewing = true
    const detail = [draft && '未发送的文字草稿将丢失。', busy && '未完成的文件操作会中断，已复制的文件会保留。',
      affected.length > 1 && '主窗口和第二显示器将一起关闭。'].filter(Boolean).join('\n')
    dialog.showMessageBox(win, {
      type:'question', message:'还有未完成的操作，确定关闭窗口？', detail,
      buttons:['继续操作','仍然关闭'], defaultId:0, cancelId:0, noLink:true
    }).then(({ response }) => {
      if (win.isDestroyed()) return
      if (response !== 1) {
        focus(win)
        win.webContents.focus()
        return
      }
      entry.confirmed = true
      win.close()
    }).catch(() => notify('notice', '未能确认关闭，已保留会话窗口。'))
      .finally(() => { entry.reviewing = false })
  }

  function makeWindow(c, secondary, onClosed) {
    const { name } = c.active
    const win = new BrowserWindow({ ...caption, width: 1280, height: 840, minWidth: 760, minHeight: 570,
      title: name + (secondary ? ' · 显示器 2' : '') + ' · ' + productName, show: false, backgroundColor: '#0d1117',
      webPreferences: { preload: viewerPreload, session: c.isolated, sandbox: true, contextIsolation: true, nodeIntegration: false } })
    const entry = { win, c, secondary }
    if (process.platform === 'win32' && ['ard','ard-high-performance'].includes(c.active.mode)) {
      entry.modifiers = require('./windows-modifiers.cjs').bindModifiers(win, app.isPackaged)
    }
    const web = win.webContents
    const id = web.id
    windows.set(id, entry)
    if (secondary) c.second = win
    else c.win = win
    entry.files = transfers(win, c.fileSession)
    if (mac) {
      const sendFull = active => { if (!web.isDestroyed()) web.send('viewer-fullscreen', active) }
      win.on('enter-full-screen', () => sendFull(true))
      win.on('leave-full-screen', () => sendFull(false))
    }
    win.on('close', event => protectClose(entry, event))
    win.on('page-title-updated', event => event.preventDefault())
    web.on('will-navigate', (event, url) => {
      if (new URL(url).origin !== c.engine.origin) event.preventDefault()
    })
    web.setWindowOpenHandler(({ url }) => {
      if (url === c.engine.origin + '/display/2') void secondDisplay(c).catch(e => notify('notice', e.message))
      return { action: 'deny' }
    })
    web.on('render-process-gone', () => {
      if (!isQuitting() && !win.isDestroyed()) { win.close(); notify('notice', '远程画面进程已退出，请重新连接。') }
    })
    win.on('closed', () => {
      entry.files.cancel()
      windows.delete(id)
      if (secondary) { c.second = null; return }
      onClosed(c)
    })
    return entry
  }
  async function secondDisplay(c) {
    if (c.second && !c.second.isDestroyed()) return focus(c.second)
    const { win } = makeWindow(c, true)
    const current = screen.getDisplayMatching(c.win.getBounds())
    const other = screen.getAllDisplays().find(d => d.id !== current.id)
    if (other) win.setBounds(other.workArea)
    try { await win.loadURL(c.engine.origin + '/display/2'); focus(win) }
    catch { if (!win.isDestroyed()) win.destroy(); throw Error('无法打开第二显示器。') }
  }

  return { open, show, cancel, focus, mini, secondDisplay, broadcast, unfinished, get: id => windows.get(id), entries: () => windows.values() }
}

module.exports = { createWindowManager }
