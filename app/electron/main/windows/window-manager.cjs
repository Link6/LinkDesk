// @ts-check
/** @import { ViewerEvents } from '../../../../contracts/channels.ts' */
/** @import { Session } from '../../../../contracts/session.ts' */
/** @import { FileRequest } from '../../../../contracts/viewer-ui.ts' */
/** @import { Owner, Prepared } from '../application/session-manager.ts' */
/** @import { WindowEntry, WindowOptions } from './types.ts' */
const { randomUUID } = require('node:crypto')
const { productName } = require('../../../package.json')
const { operationError } = require('../../../shared/failure.cjs')
const { fitBounds } = require('./window-placement.cjs')
const { restrictSession } = require('../connection/client.cjs')
const { clearClipboardStages } = require('../files/remote-files.ts')
const { clipboardOwner } = require('../files/deferred-files.ts')
const { transfers } = require('../files/transfer.ts')
const { desktopFeatures } = require('../connection/runtime.cjs')

/** @param {WindowOptions} options @param {typeof import('electron')} [api] */
function createWindowManager({ features = desktopFeatures(process.platform), caption, viewerPreload, notify, report, isQuitting }, api = require('electron')) {
  const { BrowserWindow, app, dialog, screen, session } = api
  /** @type {Map<number, WindowEntry>} */
  const windows = new Map()
  /** @type {Set<Promise<unknown>>} */
  const fileJobs = new Set()
  /** @param {Promise<string[]>} task */
  function track(task) {
    fileJobs.add(task)
    const done = () => fileJobs.delete(task)
    task.then(done,done)
  }

  /** @param {Prepared} c @param {(owner: Owner) => void} onClosed */
  async function open(c, onClosed) {
    const { engine } = c
    const isolated = session.fromPartition('remote-' + randomUUID())
    restrictSession(isolated, engine.origin)
    await isolated.cookies.set({ url: engine.origin, name: 'zdesk_session', value: engine.takeCookie(),
      httpOnly: true, sameSite: 'strict', path: '/' })
    if (isQuitting()) throw operationError('CANCELLED', '应用正在关闭。')
    return makeWindow(c, isolated, onClosed)
  }

  /** @param {WindowEntry} entry @param {AbortSignal} signal */
  async function show(entry, signal) {
    const { win, c: { options, engine } } = entry
    const cancel = () => { if (!win.isDestroyed()) win.webContents.stop() }
    signal.throwIfAborted()
    signal.addEventListener('abort', cancel, { once:true })
    try { await win.loadURL(engine.origin) }
    catch (err) {
      // Stopping the load on quit also rejects the navigation promise.
      signal.throwIfAborted()
      throw err
    }
    finally { signal.removeEventListener('abort', cancel) }
    signal.throwIfAborted()
    if (isQuitting()) throw operationError('CANCELLED', '远程窗口已关闭。')
    if (win.isDestroyed()) throw operationError('SESSION_CLOSED', '远程窗口已关闭。')
    if (options.fullscreen && !options.mini) win.maximize()
    win.show()
    if (options.mini) await mini(entry, true)
  }

  // A retired session can still have a draft window. Match the owner object,
  // never the device ID, when addressing its windows.
  /** @param {Owner} c */
  function owned(c) {
    return [...windows.values()].filter(entry => entry.c === c && !entry.win.isDestroyed())
  }
  /** @param {Owner} c */
  function retire(c) {
    for (const entry of owned(c)) {
      entry.retired = true
      if (!isQuitting()) entry.win.webContents.send('viewer-ended')
    }
  }
  /** @param {WindowEntry} entry @param {FileRequest} data */
  async function fileAction(entry, data) {
    if (isQuitting()) throw operationError('CANCELLED', '应用正在关闭。')
    const job = entry.files.action(data)
    fileJobs.add(job)
    try {
      const result = await job
      for (const other of owned(entry.c)) {
        if (other !== entry) other.win.webContents.send('file-target', other.files.summary())
      }
      return result
    } finally { fileJobs.delete(job) }
  }
  async function stopTransfers() {
    for (const entry of windows.values()) entry.files.cancel()
    if (!fileJobs.size) return clearClipboardStages()
    // Allow partial-copy cleanup, even for a window that just closed. A
    // system file picker or unresponsive share must not prevent app exit.
    /** @type {NodeJS.Timeout | undefined} */
    let timer
    try {
      await Promise.race([
        Promise.allSettled(fileJobs),
        new Promise(resolve => { timer = setTimeout(resolve, 5000) })
      ])
    } finally { clearTimeout(timer); await clearClipboardStages() }
  }
  /** @param {Owner} c */
  function closeSecondary(c) {
    for (const entry of owned(c)) if (entry.secondary) entry.win.close()
  }
  /** @template {keyof ViewerEvents} K @param {Owner} c @param {K} channel @param {ViewerEvents[K]} args */
  function send(c, channel, ...args) {
    for (const { win } of owned(c)) win.webContents.send(channel, ...args)
  }
  /** @template {keyof ViewerEvents} K @param {Owner} c @param {K} channel @param {ViewerEvents[K]} args */
  function sendPrimary(c, channel, ...args) {
    const primary = owned(c).find(entry => !entry.secondary)
    primary?.win.webContents.send(channel, ...args)
  }

  /** @param {Session[]} list */
  function broadcast(list) {
    for (const { win } of windows.values()) if (!win.isDestroyed()) win.webContents.send('sessions', list)
  }

  /** @param {WindowEntry} entry */
  function hasWork(entry) { return entry.draft || entry.files.busy() }
  function unfinished() { return [...windows.values()].some(hasWork) }

  /** @param {Electron.BrowserWindow | undefined | null} win */
  function focus(win) {
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  /** @param {WindowEntry} entry @param {boolean} enable */
  async function mini(entry, enable) {
    const { win } = entry
    const restore = entry.restore
    if (enable === !!restore) return { mini: enable }
    if (win.isFullScreen()) throw operationError('INVALID_REQUEST', '请先退出全屏。')
    if (enable) {
      const area = screen.getDisplayMatching(win.getBounds()).workArea
      entry.restore = { bounds: win.getNormalBounds(), maximized: win.isMaximized() }
      if (win.isMaximized()) win.unmaximize()
      if (features.nativeFullScreen) win.setFullScreenable(false)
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
    } else if (restore) {
      const { bounds, maximized } = restore
      entry.restore = null
      win.setAlwaysOnTop(false)
      if (features.nativeFullScreen) win.setFullScreenable(true)
      win.setMinimumSize(760, 570)
      win.setBounds(fitBounds(bounds, screen.getAllDisplays(), screen.getPrimaryDisplay()))
      if (maximized) win.maximize()
    }
    return { mini: enable }
  }

  // Keep unfinished text in the isolated renderer. The main process only
  // knows whether there is work to protect when a window is about to close.
  /** @param {WindowEntry} entry @param {Electron.Event} event */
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
        for (const item of affected) {
          if (item.retired && item.draft && !item.win.isDestroyed()) item.win.webContents.send('viewer-ended')
        }
        return
      }
      entry.confirmed = true
      win.close()
    }).catch(() => notify('notice', '未能确认关闭，已保留会话窗口。'))
      .finally(() => { entry.reviewing = false })
  }

  /** @param {Prepared} c @param {Electron.Session} isolated @param {(owner: Owner) => void} [onClosed] */
  function makeWindow(c, isolated, onClosed) {
    const secondary = !onClosed
    const { name } = c.active
    const win = new BrowserWindow({ ...caption, width: 1280, height: 840, minWidth: 760, minHeight: 570,
      title: name + (secondary ? ' · 显示器 2' : '') + ' · ' + productName, show: false, backgroundColor: '#0d1117',
      webPreferences: { preload: viewerPreload, session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false } })
    const native = features.windows && !secondary && c.active.mode.startsWith('ard') && c.engine.openFileCopy
      ? { open:c.engine.openFileCopy, packaged:app.isPackaged } : undefined
    /** @type {WindowEntry} */
    const entry = { win, c, secondary, files:transfers(win, c.fileSession, api, native,
      !secondary && c.active.mode !== 'vnc' && c.engine.fileClipboard && c.engine.openFileCopy
        ? { host:c.engine.fileClipboard, open:c.engine.openFileCopy, mode:() => c.options.clipboard,
          offer:clipboardOwner(app.isPackaged), track }
        : undefined) }
    if (features.modifierHelper(c.active.mode)) {
      entry.modifiers = require('./windows-modifiers.cjs').bindModifiers(win, app.isPackaged)
    }
    const web = win.webContents
    const id = web.id
    windows.set(id, entry)
    if (features.nativeFullScreen) {
      /** @param {boolean} active */
      const sendFull = active => { if (!web.isDestroyed()) web.send('viewer-fullscreen', active) }
      win.on('enter-full-screen', () => sendFull(true))
      win.on('leave-full-screen', () => sendFull(false))
    }
    win.on('close', event => protectClose(entry, event))
    win.on('page-title-updated', event => event.preventDefault())
    web.on('will-navigate', event => {
      if (new URL(event.url).origin !== c.engine.origin) event.preventDefault()
    })
    web.setWindowOpenHandler(({ url }) => {
      if (url === c.engine.origin + '/display/2') {
        void secondDisplay(c).catch(/** @param {unknown} err */ err =>
          notify('notice', err instanceof Error ? err.message : '无法打开第二显示器。'))
      }
      return { action: 'deny' }
    })
    web.on('render-process-gone', () => {
      if (!isQuitting() && !win.isDestroyed()) {
        report?.('window', 'WINDOW_EXITED')
        win.close()
        notify('notice', '远程画面进程已退出，请重新连接。')
      }
    })
    win.on('closed', () => {
      entry.files.cancel()
      windows.delete(id)
      if (!onClosed) return
      for (const other of owned(c)) {
        if (!other.secondary) continue
        // A crashed or forcibly destroyed primary skipped the combined review.
        // Let a surviving display protect its own draft or transfer.
        if (!entry.confirmed && !isQuitting() && hasWork(other)) {
          other.win.close()
          // Release the session now, then restore Home when the last retained window closes.
          if (!other.win.isDestroyed()) other.win.once('closed', () => onClosed(c))
        } else other.win.destroy()
      }
      onClosed(c)
    })
    return entry
  }
  /** @param {Prepared} c */
  async function secondDisplay(c) {
    const entries = owned(c)
    const primary = entries.find(entry => !entry.secondary)
    if (isQuitting()) throw operationError('CANCELLED', '远程窗口已关闭。')
    if (!primary || primary.retired) throw operationError('SESSION_CLOSED', '远程窗口已关闭。')
    const second = entries.find(entry => entry.secondary)
    if (second) return focus(second.win)
    const { win } = makeWindow(c, primary.win.webContents.session)
    const current = screen.getDisplayMatching(primary.win.getBounds())
    const other = screen.getAllDisplays().find(d => d.id !== current.id)
    if (other) win.setBounds(other.workArea)
    try { await win.loadURL(c.engine.origin + '/display/2'); focus(win) }
    catch {
      if (!win.isDestroyed()) win.destroy()
      throw operationError(isQuitting() ? 'CANCELLED' : 'OPERATION_FAILED', '无法打开第二显示器。')
    }
  }

  /** @param {number} id */
  function get(id) { return windows.get(id) }

  return {
    open, show, retire, focus, mini, secondDisplay, closeSecondary, send, sendPrimary, broadcast, unfinished,
    fileAction, stopTransfers, get, hasViewers: () => windows.size > 0
  }
}

module.exports = { createWindowManager }
