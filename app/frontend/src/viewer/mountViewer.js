// @ts-check
/** @import { ViewerConfig } from '../../../../contracts/viewer-ui.ts' */
import { createShortcutMapper } from '../../../shared/input/shortcuts.js'
import { mountChrome } from './Chrome.jsx'
import { mountKeyboard } from './Keyboard.jsx'
import { mountInputTools } from './InputPanel.jsx'
import { createPanels } from './panelActions.js'

const statusLabels = {
  connected: '已连接', failed: '连接失败', connecting: '连接中…', waiting: '等待连接',
  reconnecting: '正在重连', disconnected: '已断开'
}

export function viewerPlatform(config) {
  const macHost = config.platform === 'darwin'
  const isMac = config.mode === 'ard' || config.mode === 'ard-high-performance'
  return { macHost, isMac, supportsMapping: !macHost && config.windows && isMac }
}

/**
 * Mount one set of controls. Native focus, physical keys and remote layout
 * are optional. An ordinary browser only needs the action API and snapshots.
 * @param {ShadowRoot} root
 * @param {ViewerConfig} initial
 * @param {import('../../../../contracts/viewer-ui.ts').ViewerApi} api
 * @param {{
 *   mapper?: ReturnType<typeof createShortcutMapper>,
 *   physical?: ReturnType<typeof import('../../../shared/input/mac-keys.js').macPhysicalKeys>,
 *   sendVirtual?: (codes: string[], caps?: boolean) => boolean,
 *   focusSurface?: () => void, resetKeys?: () => void,
 *   surface?: () => HTMLElement | null, menuVisible?: () => boolean,
 *   guard?: (locked: boolean) => void, layout?: () => void
 * }} [remote]
 */
export function mountViewer(root, initial, api, remote = {}) {
  const config = { ...initial }
  const { macHost, isMac, supportsMapping } = viewerPlatform(config)
  const win = root.ownerDocument.defaultView
  const host = /** @type {HTMLElement} */ (root.host)
  const lifecycle = new win.AbortController()
  const { signal } = lifecycle
  host.dataset.platform = config.platform
  host.dataset.glass = config.glass

  let live = false, blocked = true, smart = config.smartKeys
  let mini = !!config.mini && !config.secondary, miniLock = true, changingWindow = false
  let nativeFull = macHost && !!config.nativeFull, full = false, keyboardLocked = false
  let prompt = config.fullscreen && !config.secondary
  let barVisible = true, keyboardVisible = false, autoHide, toastTimeout
  let zoom = config.zoom, zoomWrites = 0
  const guarded = () => mini && miniLock
  const active = () => !signal.aborted && live && !blocked && !guarded()
  const surface = () => remote.surface?.()
  const mapper = remote.mapper ?? createShortcutMapper(() => {}, sendCombo)
  const send = remote.sendVirtual ?? sendCombo

  function update(patch) {
    if (!signal.aborted) chrome.update(patch)
  }
  function notice(text) {
    if (signal.aborted) return
    win.clearTimeout(toastTimeout)
    update({ notice: text })
    toastTimeout = win.setTimeout(() => update({ notice: '' }), 3400)
  }
  function focusSurface() {
    if (!signal.aborted) remote.focusSurface?.()
  }
  function sendCombo(codes, caps = false) {
    if (!active()) return false
    void api.command('combo', { codes, caps }).then(result => {
      if (result.ok === false) notice(result.error || '按键发送失败')
    })
    return true
  }
  function layout() {
    if (signal.aborted) return
    update({ fit: mini || keyboardVisible || zoom === 'fit', zoom })
    remote.layout?.()
  }
  function showKeyboard(show) {
    if (!show) keyboard.reset()
    else { tools.close(); input.close() }
    keyboardVisible = show
    update({ keyboard: show })
    layout()
    focusSurface()
  }
  function more() {
    tools.close()
    input.close()
    showKeyboard(false)
    void api.command('menu')
  }

  async function save(patch) {
    try {
      const result = await api.save(patch)
      if (result.error) notice(result.error)
      return result
    } catch {
      const error = '无法保存当前设置，请稍后重试'
      notice(error)
      return { error }
    }
  }
  function setZoom(value) {
    zoom = value
    zoomWrites++
    layout()
    void save({ zoom: value }).finally(() => {
      if (--zoomWrites === 0) { zoom = config.zoom; layout() }
    })
  }
  async function toggleSmart() {
    const next = !smart
    const result = await api.setSmart(next)
    notice(result.error || (next ? '已启用快捷键转换' : '已关闭快捷键转换'))
    focusSurface()
  }
  // A completed read cannot be reused after disconnecting or changing modes,
  // even if the next connection has the same settings.
  let clipboardRevision = 0
  function beginTextTransfer() {
    const revision = clipboardRevision
    return () => revision === clipboardRevision && !signal.aborted && live &&
      !clipboardRequest && config.clipboard !== 'off'
  }
  /** @param {ViewerConfig['clipboard']} mode */
  function reflectClipboard(mode) {
    if (config.clipboard === mode) return
    clipboardRevision++
    config.clipboard = mode
    update({ clipboard: mode, clipboardOff: mode === 'off' })
  }
  // Only the host's saved preference triggers a change. Keep showing the
  // working mode until the engine acknowledges it, including on other displays.
  /** @type {{ mode: ViewerConfig['clipboard'] } | null} */
  let clipboardRequest = null
  /** @param {ViewerConfig['clipboard']} mode */
  async function syncClipboard(mode) {
    if (mode === (clipboardRequest?.mode ?? config.clipboard)) return
    const request = { mode }
    clipboardRevision++
    clipboardRequest = request
    try {
      const result = await api.command('clipboard', request)
      if (signal.aborted || clipboardRequest !== request || config.clipboard === mode) return
      if (result.ok === false) return notice('本次会话未能切换剪贴板模式。' + result.error)
      reflectClipboard(mode)
    } catch {
      if (clipboardRequest === request) notice('本次会话未能切换剪贴板模式，请重试')
    } finally {
      if (clipboardRequest === request) clipboardRequest = null
    }
  }
  /**
   * @param {Partial<import('../../../../contracts/settings.ts').Settings>} values
   * @param {ViewerConfig['input']} [prefs]
   */
  function preferences(values, prefs) {
    if (signal.aborted) return
    const { clipboard: nextClipboard, virtualDisplay: _virtualDisplay, ...settings } = values
    if (values.keyMode !== undefined && config.keyMode !== values.keyMode) {
      remote.resetKeys?.()
      void api.command('release')
      void api.command('keyMode', { mode: values.keyMode })
    }
    if (nextClipboard !== undefined) void syncClipboard(nextClipboard)
    Object.assign(config, settings)
    host.dataset.glass = config.glass
    if (!zoomWrites) zoom = config.zoom
    if (prefs) input.replacePreferences({ ...prefs, mode: config.keyMode })
    if (smart !== config.smartKeys) mapper.reset()
    smart = config.smartKeys
    const { quality, clipboard, glass } = config
    update({ smart, quality, clipboard, glass, clipboardOff: clipboard === 'off' })
    input.sync(smart, blocked, config.keyMode)
    layout()
  }

  function bar(show) {
    barVisible = show
    update({ bar: show })
    host.toggleAttribute('data-folded', !show)
    layout()
  }
  function hideLater() {
    win.clearTimeout(autoHide)
    if (signal.aborted || !live || !barVisible) return
    autoHide = win.setTimeout(() => {
      if (chrome.barInUse() || keyboardVisible ||
          tools.open() || input.isOpen() || remote.menuVisible?.()) hideLater()
      else bar(false)
    }, full || mini ? 2200 : 4200)
  }
  function fullButton() {
    const fullTitle = full ? (keyboardLocked ? '退出沉浸式全屏' : '退出全屏 · 系统快捷键可能留在本机') :
      macHost ? '沉浸式全屏' : '沉浸式全屏 · F11'
    update({ full, fullTitle })
  }
  function fullscreen(native) {
    nativeFull = native
    full = nativeFull || !!root.ownerDocument.fullscreenElement
    const caption = !full && !!(config.windows || macHost)
    update({ caption })
    host.toggleAttribute('data-caption', caption)
    fullButton()
    bar(live)
    hideLater()
  }
  async function toggleFull() {
    // The macOS green button can enter native full screen without a DOM
    // fullscreen element. Exit that mode without entering a second one.
    if (nativeFull && !root.ownerDocument.fullscreenElement) {
      const result = await api.exitFullscreen()
      if (result.error) notice(result.error)
    } else {
      const answer = await api.command('fullscreen')
      if (answer.ok === false) notice(answer.error || '无法切换全屏')
    }
    focusSurface()
  }
  function syncGuard() {
    const lock = guarded() && live
    host.toggleAttribute('data-guarded', lock)
    host.toggleAttribute('data-mini', mini)
    update({ cover: lock && !blocked, mini, locked: miniLock })
    remote.guard?.(lock)
  }
  async function toggleMini() {
    if (changingWindow) return
    tools.close()
    input.close()
    showKeyboard(false)
    changingWindow = true
    const result = await api.setMini(!mini).finally(() => { changingWindow = false })
    if (signal.aborted) return
    if (result.error) return notice(result.error)
    if (result.warning) notice(result.warning)
    mini = !!result.mini
    miniLock = true
    syncGuard()
    bar(true)
    hideLater()
    focusSurface()
  }

  // A paste has no drop event. Use the last real click on this display,
  // never the location of the toolbar button or a guessed screen centre.
  let finderClick
  function surfacePoint(event) {
    const el = surface()
    if (!active() || !el || !event.composedPath().includes(el)) return
    const rect = el.getBoundingClientRect()
    const x = (event.clientX - rect.left) / rect.width, y = (event.clientY - rect.top) / rect.height
    if (x >= 0 && x < 1 && y >= 0 && y < 1) return { x, y }
  }
  const tools = createPanels({
    pastePoint: () => active() && finderClick?.surface === surface() ? finderClick?.point : undefined,
    api, config, notice, save, setZoom, focusSurface, update, signal, beginTextTransfer,
    beforeOpen() {
      input.close()
      showKeyboard(false)
      mapper.reset()
      if (remote.physical) surface()?.blur()
    }
  })
  const chrome = mountChrome(root, config, supportsMapping, {
    ...tools.actions, more, toggleSmart, toggleFull, toggleMini, showKeyboard, hideLater,
    closeWindow: () => api.close(),
    toggleInput: () => input.isOpen() ? input.close(true) : input.open(),
    toggleFit() { setZoom(zoom === 'fit' ? '100' : 'fit'); focusSurface() },
    toggleLock() { miniLock = !miniLock; syncGuard(); focusSurface() },
    showBar(show) { bar(show); hideLater(); focusSurface() }
  })
  const keyboard = mountKeyboard(chrome.keys, {
    isMac, physical: remote.physical, send, close: () => showKeyboard(false)
  })
  const input = mountInputTools(root, {
    isMac, macHost, supportsMapping, mapper, keyboard, send, focusSurface, notice, smart,
    sendText: text => api.command('paste', { text }),
    active, surface, preferences: config.input, more,
    save: prefs => api.saveInput(prefs),
    setMapping: (smartLabel, smartTitle) => update({ smartLabel, smartTitle }),
    onDraft: present => api.onDraft(present),
    onVisible: inputOpen => update({ inputOpen }),
    onOpen() { tools.close(); showKeyboard(false) }
  })

  win.addEventListener('pointerdown', event => {
    if (tools.open() && event.target !== host) tools.close()
  }, { capture: true, signal })
  win.addEventListener('mousemove', event => {
    if (full && event.clientY < 4 && !event.buttons && Math.abs(event.clientX - win.innerWidth / 2) < 100 &&
        !barVisible) { bar(true); hideLater() }
  }, { signal })
  root.ownerDocument.addEventListener('fullscreenchange', () => {
    fullscreen(nativeFull)
    focusSurface()
  }, { signal })
  let showDrag = () => {}
  if (api.filePath) {
    const appleDrag = config.windows && isMac && !config.secondary
    if (appleDrag) {
      // Keep the original Chromium gesture through mouse-up, including
      // outside the viewer. A helper started after button-down cannot own it.
      const capture = { capture:true, signal }
      let pointer, press, pending, clearCursor = () => {}
      showDrag = () => {
        const el = surface()
        if (!pending || !el) return
        const old = el.style.cursor
        el.style.setProperty('cursor','copy','important')
        clearCursor = () => {
          if (el.style.getPropertyPriority('cursor') === 'important' && el.style.cursor === 'copy') el.style.cursor = old
          clearCursor = () => {}
        }
      }
      function finish(point = undefined) {
        clearCursor()
        pointer = undefined
        const token = pending
        pending = undefined
        if (token) void api.files({type:'dragEnd',token,point}).catch(() => {})
      }
      win.addEventListener('pointerdown', event => {
        if (!event.isTrusted || event.pointerType !== 'mouse') return
        if (pending) finish()
        const el = surface()
        if (!el || !event.composedPath().includes(el)) return
        finderClick = undefined
        if (event.button !== 0 || !active()) return
        press = {x:event.clientX,y:event.clientY}
        pointer = event.pointerId
        el.setPointerCapture(pointer)
      }, capture)
      win.addEventListener('pointermove', event => {
        if (!event.isTrusted || pointer !== event.pointerId || pending || !(event.buttons & 1) || !active()) return
        if (press && Math.hypot(event.clientX - press.x,event.clientY - press.y) > 4) press = undefined
        if (event.clientX >= 0 && event.clientX < win.innerWidth &&
            event.clientY >= 0 && event.clientY < win.innerHeight) return
        const token = win.crypto.randomUUID()
        pending = token
        void tools.dragOut(token).finally(() => {
          if (pending === token) {
            clearCursor()
            pending = pointer = undefined
          }
        })
      }, capture)
      win.addEventListener('pointerup', event => {
        if (!event.isTrusted || pointer !== event.pointerId) return
        const outside = event.clientX < 0 || event.clientX >= win.innerWidth ||
          event.clientY < 0 || event.clientY >= win.innerHeight
        if (press && !pending && !outside && event.button === 0 && Math.hypot(event.clientX - press.x,event.clientY - press.y) <= 4) {
          finderClick = {surface:surface(),point:surfacePoint(event)}
        }
        finish(outside && active() && event.button === 0 ?
          {x:Math.round(event.screenX),y:Math.round(event.screenY)} : undefined)
      }, capture)
      win.addEventListener('dragstart', event => {
        if (pointer !== undefined) event.preventDefault()
      }, capture)
      win.addEventListener('pointercancel', event => {
        if (event.isTrusted && pointer === event.pointerId) finish()
      }, capture)
      win.addEventListener('keydown', event => {
        if (event.isTrusted && event.key === 'Escape') finish()
      },capture)
      win.addEventListener('lostpointercapture', event => {
        if (event.isTrusted && pointer === event.pointerId) finish()
      },capture)
      win.addEventListener('blur', () => { finderClick = undefined; finish() }, {signal})
      signal.addEventListener('abort', () => finish(), {once:true})
    }
    win.addEventListener('dragover', event => {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    }, { signal })
    win.addEventListener('drop', event => {
      event.preventDefault()
      if (!event.isTrusted || !live || guarded()) return
      const files = Array.from(event.dataTransfer.files, file => api.filePath(file)).filter(Boolean)
      if (!files.length) return
      void tools.dropFiles(files, appleDrag ? surfacePoint(event) : undefined)
    }, { signal })
  }

  /** @param {import('../../../../contracts/viewer-ui.ts').ViewerSnapshot} state */
  function render(state) {
    if (signal.aborted) return
    const wasLive = live, wasBlocked = blocked
    live = !!state.connected
    if (wasLive && !live) clipboardRevision++
    // The engine can still report the applied mode after a command times out.
    if (state.clipboard) reflectClipboard(state.clipboard)
    blocked = !live || !!state.blocked
    if (blocked) finderClick = undefined
    keyboardLocked = !!state.keyboardLocked
    syncGuard()
    fullButton()
    update({ live, blocked, status: statusLabels[state.phase] })
    if (wasLive !== live) { bar(live); hideLater() }
    if (wasLive !== live || wasBlocked !== blocked) {
      input.sync(smart, blocked)
      if (blocked) { mapper.reset(); showKeyboard(false) }
      else {
        focusSurface()
        if (prompt) {
          prompt = false
          notice(macHost ? '已最大化，点击全屏进入沉浸模式' : '已最大化，点击全屏或按 F11 进入沉浸模式')
        }
      }
      layout()
    }
    tools.render(state, state.phase)
  }

  tools.target(config.transfer)
  preferences({})
  fullscreen(nativeFull)
  render({ phase: 'connecting', connected: false, blocked: true })
  const clock = win.setInterval(tools.tick, 1000)
  return {
    render, preferences, fullscreen, notice, toggleFull, guarded, showDrag,
    ping: tools.ping, target: tools.target, progress: tools.progress, pasteState: tools.pasteState,
    sessions: list => update({ sessions: list || [] }),
    get mini() { return mini },
    get clipboard() { return config.clipboard },
    measure: chrome.measure, observeSize: chrome.observeSize,
    tools, input, keyboard,
    dispose() {
      if (signal.aborted) return
      lifecycle.abort()
      win.clearInterval(clock)
      win.clearTimeout(autoHide)
      win.clearTimeout(toastTimeout)
      input.dispose()
      keyboard.dispose()
      chrome.dispose()
    }
  }
}
