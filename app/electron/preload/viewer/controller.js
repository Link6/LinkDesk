// @ts-check
// Runs only in the isolated preload of the per-connection window. Reuse the
// gateway's focused input surface so its session and key-release rules apply.
import { ipcRenderer, webUtils } from 'electron'
import { mountKeyboard } from '../../../frontend/src/viewer/Keyboard.jsx'
import { mountInputTools } from '../../../frontend/src/viewer/InputPanel.jsx'
import { mountChrome } from '../../../frontend/src/viewer/Chrome.jsx'
import { mountPanels } from '../../../frontend/src/viewer/Panels.jsx'
import { bindInput } from './focus.js'
import { createLayout, slot } from './layout.js'
import { createBridge } from './bridge.ts'

export function installViewer(config) {
  const macHost = config.platform === 'darwin'
  const isMac = config.mode === 'ard' || config.mode === 'ard-high-performance'
  const supportsMapping = !macHost && config.windows && isMac
  const host = document.createElement('div')
  host.id = 'desktop-tools'
  host.dataset.platform = config.platform || process.platform
  const root = host.attachShadow({ mode: 'open' })
  const ui = id => root.getElementById(id)
  const update = mountChrome(root, config, supportsMapping)
  document.body.append(host)
  host.dataset.glass = config.glass

  let overlay, live = false, blocked = true, smart = config.smartKeys, tools, input
  let nativeFull = macHost && !!config.nativeFull
  let mini = config.mini && !config.secondary, full = false, state = {}
  let miniLock = true, changingWindow = false
  const guarded = () => mini && miniLock
  let zoom = config.zoom, lastStatus, autoHide, toastTimeout
  function notice(text) {
    clearTimeout(toastTimeout)
    update({ notice: text })
    toastTimeout = setTimeout(() => update({ notice: '' }), 3400)
  }
  const { command, listen, ready } = createBridge(document)
  const { layout, insets, trackPicture } = createLayout({
    host, ui, isMac, config, update, command, ready, current: () => ({ live, mini, state, zoom })
  })
  const { mapper, physical, resetKeys, syncRemoteFocus, focusSurface, sendVirtual } = bindInput({
    host, config, macHost, isMac, supportsMapping, command, notice, guarded, toggleFull,
    view: {
      get overlay() { return overlay },
      get live() { return live },
      get blocked() { return blocked },
      get mini() { return mini },
      get tools() { return tools },
      get input() { return input },
      get keyboard() { return keyboard }
    }
  })
  const keyboard = mountKeyboard(ui('keys'), { isMac, physical, send:sendVirtual, close: () => showKeyboard(false) })
  function showKeyboard(show) {
    if (!show) keyboard.reset()
    if (show) { tools?.close(); input?.close() }
    update({ keyboard: show })
    layout()
    focusSurface()
  }
  function save(patch) {
    return ipcRenderer.invoke('viewer-settings', patch).then(r => { if (r.error) notice(r.error); return r })
  }
  let zoomWrites = 0
  function setZoom(value) {
    zoom = value
    zoomWrites++
    layout()
    void save({ zoom:value }).finally(() => {
      if (--zoomWrites === 0) { zoom = config.zoom; layout() }
    })
  }
  function setSmart(value, keyMode) {
    if (smart !== value) mapper.reset()
    smart = value
    update({ smart })
    input?.sync(smart, blocked, keyMode)
  }
  function bar(show) {
    update({ bar: show })
    host.toggleAttribute('data-folded', !show)
    layout()
  }
  function hideLater() {
    clearTimeout(autoHide)
    if (!live || ui('bar').hidden) return
    autoHide = setTimeout(() => {
      if (ui('bar').matches(':hover, :focus-within') || !ui('keys').hidden || tools.open() ||
          input.isOpen() || slot('menu')) hideLater()
      else bar(false)
    }, full || mini ? 2200 : 4200)
  }
  function fullButton() {
    const fullTitle = full ? (state.keyboardLocked ? '退出沉浸式全屏' : '退出全屏 · 系统快捷键可能留在本机') :
      macHost ? '沉浸式全屏' : '沉浸式全屏 · F11'
    update({ full, fullTitle })
  }
  function syncFull() {
    full = nativeFull || !!document.fullscreenElement
    const caption = !full && !!(config.windows || macHost)
    update({ caption })
    host.toggleAttribute('data-caption', caption)
    fullButton()
    bar(live)
    hideLater()
  }
  async function toggleFull() {
    // The green window button enters native full screen without a DOM
    // fullscreen element. Do not enter a second mode when exiting that one.
    if (nativeFull && !document.fullscreenElement) {
      const result = await ipcRenderer.invoke('viewer-exit-fullscreen')
      if (result.error) notice(result.error)
    } else {
      const answer = await command('fullscreen')
      if (answer.ok === false) notice(answer.error || '无法切换全屏')
    }
    focusSurface()
  }
  function syncGuard() {
    // A dblclick arrives after both presses. Catch the pointer on a local
    // surface from the first press to keep them off the remote desktop.
    const lock = guarded() && live
    host.toggleAttribute('data-guarded', lock)
    update({ cover: lock && !blocked, mini, locked: miniLock })
    if (overlay && overlay.inert !== lock) {
      if (lock) {
        mapper.reset()
        keyboard.reset()
        overlay.blur()
        void command('release')
      }
      overlay.inert = lock
    }
  }
  function syncMini() {
    syncGuard()
    host.toggleAttribute('data-mini', mini)
    layout()
  }
  async function toggleMini() {
    tools.close()
    input.close()
    showKeyboard(false)
    if (changingWindow) return
    changingWindow = true
    const result = await ipcRenderer.invoke('viewer-mini', !mini).finally(() => { changingWindow = false })
    if (result.error) return notice(result.error)
    if (result.warning) notice(result.warning)
    mini = result.mini
    miniLock = true
    syncMini()
    bar(true)
    hideLater()
    focusSurface()
  }
  tools = mountPanels(root, {
    api: {
      switchSession: id => ipcRenderer.invoke('viewer-switch', id),
      files: request => ipcRenderer.invoke('viewer-files', request),
      filePath: file => webUtils.getPathForFile(file),
      time: () => ipcRenderer.invoke('viewer-time'),
      onPing: receive => ipcRenderer.on('ping', (_, value) => receive(value)),
      onTarget: receive => ipcRenderer.on('file-target', (_, value) => receive(value)),
      onProgress: receive => ipcRenderer.on('file-progress', (_, value) => receive(value))
    },
    ui, config, command, notice, save, setZoom, focusSurface, update,
    beforeOpen() { input.close(); showKeyboard(false); mapper.reset(); if (physical) overlay?.blur() }
  })
  input = mountInputTools(root, {
    isMac, macHost, supportsMapping, mapper, keyboard, send:sendVirtual, focusSurface, notice, smart,
    sendText: text => command('paste', {text}),
    active: () => live && !blocked && !guarded(), surface: () => overlay, preferences: config.input,
    save: prefs => ipcRenderer.invoke('viewer-input', prefs),
    setMapping: (smartLabel, smartTitle) => update({ smartLabel, smartTitle }),
    onDraft: present => { void ipcRenderer.invoke('viewer-draft', present) },
    onOpen() { tools.close(); showKeyboard(false) }
  })
  ipcRenderer.on('preferences', (_, values, prefs) => {
    if (config.keyMode !== values.keyMode) {
      resetKeys()
      void command('release')
      void command('keyMode', {mode:values.keyMode})
    }
    if (config.clipboard !== values.clipboard) void command('clipboard', {mode:values.clipboard})
    Object.assign(config, values)
    host.dataset.glass = config.glass
    const glass = ui('glass')
    if (glass instanceof HTMLSelectElement) glass.value = config.glass
    if (!zoomWrites) zoom = values.zoom
    if (prefs) input.replacePreferences?.({ ...prefs, mode:values.keyMode })
    setSmart(values.smartKeys, values.keyMode)
    layout()
  })
  ipcRenderer.on('notice', (_, message) => notice(message))
  ipcRenderer.on('sessions', (_, sessions) => tools.sessions(sessions))
  ui('smart').onclick = async () => {
    const next = !smart
    const result = await ipcRenderer.invoke('viewer-smart-keys', next)
    notice(result.error || (next ? '已启用快捷键转换' : '已关闭快捷键转换'))
    focusSurface()
  }
  ui('keyboard').onclick = () => showKeyboard(ui('keys').hidden)
  ui('fit').onclick = () => { setZoom(zoom === 'fit' ? '100' : 'fit'); focusSurface() }
  ui('full').onclick = toggleFull
  ui('mini').onclick = toggleMini
  ui('disconnect').onclick = () => { void ipcRenderer.invoke('viewer-close') }
  ui('more').onclick = () => {
    tools.close()
    input.close()
    showKeyboard(false)
    void command('menu')
  }
  ui('collapse').onclick = ui('handle').onclick = () => {
    bar(ui('bar').hidden)
    hideLater()
    focusSurface()
  }
  ui('bar').addEventListener('mouseleave', hideLater)
  ui('identity').ondblclick = () => { if (mini) void toggleMini() }
  ui('mini-cover').ondblclick = () => { if (guarded()) void toggleMini() }
  ui('mini-lock').onclick = () => {
    miniLock = !miniLock
    syncGuard()
    focusSurface()
  }
  window.addEventListener('mousemove', event => {
    if (full && event.clientY < 4 && !event.buttons && Math.abs(event.clientX - innerWidth / 2) < 100 &&
        ui('bar').hidden) { bar(true); hideLater() }
  })
  document.addEventListener('fullscreenchange', () => { syncFull(); syncMini(); focusSurface() })
  if (macHost) ipcRenderer.on('viewer-fullscreen', (_, active) => {
    nativeFull = !!active
    syncFull()
    syncMini()
  })
  let previousLock, prompt = config.fullscreen && !config.secondary
  function sync() {
    trackPicture()
    const wasLive = live, wasBlocked = blocked, previousOverlay = overlay
    overlay = slot('input')
    live = !!state.connected
    blocked = !live || !overlay || !!state.blocked
    if (wasLive !== live || wasBlocked !== blocked || previousOverlay !== overlay) syncGuard()
    if (macHost || physical) syncRemoteFocus()
    // Chromium's fullscreen lock would otherwise take priority over the
    // viewer's own focus-scoped handler, even inside local text fields.
    if (physical && state.keyboardLocked && !previousLock) navigator.keyboard?.unlock()
    previousLock = state.keyboardLocked
    fullButton()
    const status = state.phase || 'connecting'
    const text = { connected:'已连接', failed:'连接失败', connecting:'连接中…', waiting:'等待连接', reconnecting:'正在重连', disconnected:'已断开' }
    update({ live, blocked, status: text[status] })
    if (lastStatus !== status + state.error) {
      lastStatus = status + state.error
      void ipcRenderer.invoke('viewer-status', { status, detail:state.error })
    }
    if (wasLive !== live) { bar(live); hideLater() }
    if (wasLive !== live || wasBlocked !== blocked) {
      input.sync(smart, blocked)
      if (blocked) { mapper.reset(); showKeyboard(false) }
      else {
        focusSurface()
        if (prompt) { prompt = false; notice(macHost ? '已最大化，点击全屏进入沉浸模式' : '已最大化，点击全屏或按 F11 进入沉浸模式') }
      }
      if (!live && document.fullscreenElement) void document.exitFullscreen().catch(() => {})
      layout()
    }
    tools.render(state, status)
  }
  function configure() {
    const { audio, quality, clipboard, autoStart } = config
    void command('configure', { keyMode:config.keyMode, audio, quality, clipboard, autoStart: autoStart && !config.secondary, top:insets().top, bottom:0 })
    layout()
  }
  syncMini()
  setSmart(smart, config.keyMode)
  syncFull()
  sync()
  const dispose = listen(next => {
    const previous = state.adaptiveReduced
    state = next
    sync()
    if (previous !== state.adaptiveReduced) layout()
  }, configure, () => {
    void ipcRenderer.invoke('viewer-display', 2).then(r => r.error && notice(r.error))
  })
  window.addEventListener('pagehide', dispose, { once:true })
  // The gateway can end while the close confirmation keeps this renderer
  // alive. Preserve its local text and ignore subsequent transport updates.
  ipcRenderer.on('viewer-ended', () => {
    if (state.phase !== 'disconnected') {
      dispose()
      state = { ...state, phase:'disconnected', connected:false, blocked:true, error:null }
      sync()
    }
    input.showDraft()
  })
  setTimeout(() => { if (!ready()) notice('内置会话未就绪，请重新连接') }, 9000)
}
