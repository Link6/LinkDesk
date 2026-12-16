// @ts-check
import { invoke, on } from './ipc.ts'
import { slot } from './layout.js'
import { createShortcutMapper } from '../../../shared/input/shortcuts.js'
import { macPhysicalKeys, modifierCode } from '../../../shared/input/mac-keys.js'
import { filePasteRouter } from '../file-paste.js'

function emitKey(el, code, pressed, flags) {
  el.dispatchEvent(new KeyboardEvent(pressed ? 'keydown' : 'keyup', {
    bubbles: true, cancelable: true, code, modifierCapsLock: !!flags.caps, ...flags
  }))
}

export function bindInput({ host, macHost, isMac, supportsMapping, fileCopy, command, notice, guarded, toggleFull, view }) {
  function focusSurface() {
    if (view.live && !view.blocked && !guarded() && !view.input?.isEditing() && !view.tools?.open()) view.overlay?.focus({ preventScroll: true })
  }
  // The isolated preload owns focus. Neither a local draft nor a covered
  // surface should reserve any of the host's shortcuts.
  const physical = supportsMapping ? macPhysicalKeys(send, notice) : null
  let remoteFocus = false
  function syncRemoteFocus() {
    const active = document.activeElement
    // A hidden macOS window can keep the remote surface as activeElement.
    const remote = !!((macHost || physical) && document.hasFocus() && view.live && !view.blocked &&
      !guarded() && active && (active === view.overlay || (macHost && active === slot('input'))) &&
      !view.tools?.open() && !view.input?.isEditing())
    if (remote === remoteFocus) return
    remoteFocus = remote
    if (physical) host.dataset.systemKeys = remote ? 'pending' : 'local'
    if (!remote && physical) resetKeys()
    void invoke('viewer-remote-focus', remote)
  }
  if (macHost || physical) {
    document.addEventListener('focusin', syncRemoteFocus, true)
    document.addEventListener('focusout', syncRemoteFocus, true)
    window.addEventListener('focus', syncRemoteFocus)
    window.addEventListener('blur', syncRemoteFocus)
    syncRemoteFocus()
  }
  const mapper = createShortcutMapper((code, down, flags) => {
    if (view.overlay?.isConnected) emitKey(view.overlay, code, down, flags)
  }, send)
  function resetKeys() {
    physical?.reset()
    mapper.reset()
    pasteRouter.cancel()
  }
  function routeKey(event) {
    if (physical && (mapper.handle(event) || physical.handleCaps(event))) return
    if (physical && copyPress(event) && physical.isCopy(event,mapper)) watchCopy()
    const { shiftKey, ctrlKey, altKey, metaKey, repeat } = event
    emitKey(view.overlay,event.code,event.type === 'keydown',{
      shiftKey,ctrlKey,altKey,metaKey,repeat,caps:event.getModifierState('CapsLock')
    })
  }
  const inspect = () => invoke('viewer-clipboard-files')
  const pasteRouter = filePasteRouter({
    mac:macHost, inspect, notice,
    isPaste: physical ? event => physical.isPaste(event, mapper) : undefined,
    active:target => document.hasFocus() && target === view.overlay && view.overlay?.isConnected && view.live && !view.blocked && !guarded() &&
      !view.input?.isEditing() && view.clipboard !== 'off',
    transfer:token => view.tools.pasteFile(token),
    consume:() => mapper.consumePaste(),
    replay:routeKey
  })
  function copyPress(event) {
    return event.isTrusted && event.target === view.overlay && event.type === 'keydown' && event.code === 'KeyC' &&
      !event.repeat && !event.isComposing && !event.shiftKey
  }
  let contextMenu
  function watchCopy(menu = false) {
    contextMenu = undefined
    if (!fileCopy || view.clipboard !== 'auto' || !view.live || view.blocked || guarded()) return
    if (!document.hasFocus()) return
    void view.tools.watchCopy(invoke('viewer-remote-copy', {since:Date.now(),menu}))
  }
  // The guest owns the menu. We cannot read the selected command, so only
  // accept a fresh file offer after a genuine menu gesture on the desktop.
  if (fileCopy && isMac) {
    window.addEventListener('pointerdown', event => {
      if (!event.isTrusted) return
      if (event.target !== view.overlay || !view.live || view.blocked || guarded() || view.clipboard !== 'auto') {
        contextMenu = undefined
      } else if (event.button === 2) {
        contextMenu = {time:Date.now(),x:event.clientX,y:event.clientY}
      }
    },true)
    window.addEventListener('pointerup', event => {
      if (!contextMenu || !event.isTrusted || event.target !== view.overlay) return
      if (Date.now() - contextMenu.time > 30000) { contextMenu = undefined; return }
      if (event.button === 0 || (event.button === 2 &&
          Math.hypot(event.clientX-contextMenu.x,event.clientY-contextMenu.y) > 5)) watchCopy(true)
    },true)
    window.addEventListener('blur', () => { contextMenu = undefined })
  }
  function handleKey(raw) {
    if (raw.isTrusted && raw.code === 'Escape') contextMenu = undefined
    if (!raw.isTrusted && !raw.captured) return
    const remote = physical && raw.target === view.overlay && view.live && !view.blocked && !guarded()
    const event = remote ? physical.snapshot(raw) : raw
    if (pasteRouter.handle(event)) return
    // Physical PC-to-Mac chords are resolved inside routeKey/send.
    if (!physical && copyPress(event) && !event.altKey &&
        (event.metaKey && macHost && !event.ctrlKey || event.ctrlKey && !isMac && !event.metaKey)) watchCopy()
    if (event.code === 'F11' && event.isTrusted && !event.repeat && event.type === 'keydown' &&
      !event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey && !view.mini) {
      event.preventDefault()
      event.stopImmediatePropagation()
      void toggleFull()
      return
    }
    if (remote) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.code === 'F12' && event.ctrlKey && event.altKey && !event.shiftKey && !event.metaKey && event.type === 'keydown') {
        view.overlay.blur()
        notice('键盘已交还 Windows，点击远程画面可重新接管')
        return
      }
      routeKey(event)
    }
  }
  if (physical) {
    on('viewer-modifiers-stopped', () => {
      host.dataset.systemKeys = 'local'
      if (!remoteFocus) return
      remoteFocus = false
      resetKeys()
      void command('release')
      syncRemoteFocus()
    })
    on('viewer-modifiers-ready', () => {
      if (remoteFocus) host.dataset.systemKeys = 'remote'
    })
    on('viewer-modifiers-failed', () => {
      host.dataset.systemKeys = 'local'
      resetKeys()
      void command('release')
      notice('系统键接管失败，Windows 可能优先响应快捷键')
    })
  }
  for (const type of ['keydown', 'keyup']) window.addEventListener(type, event => {
    if (!event.isTrusted) return
    const code = physical && modifierCode(event)
    if (!code) return handleKey(event)
    event.preventDefault()
    event.stopImmediatePropagation()
    if (remoteFocus && document.hasFocus() && event.target === view.overlay) {
      handleKey({ code, type, target:view.overlay, captured:true })
    }
  }, true)
  // Mouse movement also drives the engine's missing-keyup recovery. Carry
  // the intercepted modifiers through clicks, drags and scrolling.
  if (physical) for (const type of ['mousedown','mouseup','mousemove','wheel','touchstart','touchmove','touchend']) {
    window.addEventListener(type, event => {
      if (!event.isTrusted || !remoteFocus || event.target !== view.overlay) return
      const flags = physical.flags(event)
      if (['mousedown','wheel','touchstart'].includes(type)) mapper.handlePointer(flags)
      if (Object.keys(flags).every(key => flags[key] === event[key])) return
      const init = { ...flags, bubbles:true, cancelable:true }
      let replay
      if (typeof TouchEvent !== 'undefined' && event instanceof TouchEvent) {
        replay = new TouchEvent(type, { ...init, detail:event.detail,
          touches:Array.from(event.touches), targetTouches:Array.from(event.targetTouches),
          changedTouches:Array.from(event.changedTouches) })
      } else if (event instanceof MouseEvent) {
        const pointer = { ...init, detail:event.detail, clientX:event.clientX, clientY:event.clientY,
          button:event.button, buttons:event.buttons }
        replay = event instanceof WheelEvent
          ? new WheelEvent(type, { ...pointer, deltaMode:event.deltaMode, deltaX:event.deltaX, deltaY:event.deltaY })
          : new MouseEvent(type, pointer)
      } else return
      event.stopImmediatePropagation()
      if (!view.overlay.dispatchEvent(replay)) event.preventDefault()
    }, { capture: true, passive: false })
  }
  window.addEventListener('blur', event => {
    if (event.target === window || event.target === view.overlay) resetKeys()
    if (event.target === window) view.keyboard.reset()
  }, true)

  function send(codes, caps = false) {
    if (!view.live || view.blocked || guarded() || !view.overlay?.isConnected) return false
    if (codes.length === 2 && codes[1] === 'KeyC' && codes[0].startsWith(isMac ? 'Meta' : 'Control')) watchCopy()
    void command('combo', { codes, caps }).then(r => { if (!r.ok) notice(r.error || '按键发送失败') })
    return true
  }
  function sendVirtual(codes, caps) {
    if (view.clipboard === 'off' || codes.length !== 2 || codes[1] !== 'KeyV' ||
        codes[0] !== (isMac ? 'MetaLeft' : 'ControlLeft')) return send(codes,caps)
    if (!view.live || view.blocked || guarded()) return false
    void inspect().then(result => {
      if (result.error) notice(result.error)
      else if (result.token) void view.tools.pasteFile(result.token)
      else send(codes,caps)
    }).catch(() => notice('无法读取剪贴板'))
    return true
  }
  return { mapper, physical, resetKeys, syncRemoteFocus, focusSurface, sendVirtual }
}
