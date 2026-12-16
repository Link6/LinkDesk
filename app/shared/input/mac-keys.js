// Keep modifier edges on Chromium's input queue. Separate IPC can overtake
// the letter's keyup. Electron collapses left/right modifiers, so encode
// their sides explicitly on otherwise unused, fully qualified F13-F19.
const macSwitches = ['MetaLeft','MetaRight','AltLeft','AltRight','ControlLeft','ControlRight','CapsLock']
/**
 * @param {number} index
 * @param {boolean} down
 * @returns {{ type:'keyDown' | 'keyUp', keyCode:string, modifiers:('control'|'alt'|'shift'|'meta')[] } | undefined}
 */
function modifierInput(index, down) {
  if (!macSwitches[index]) return
  return { type:down ? 'keyDown' : 'keyUp', keyCode:'F' + (13 + index),
    modifiers:['control','alt','shift','meta'] }
}
function modifierCode(event) {
  if (event.ctrlKey && event.altKey && event.shiftKey && event.metaKey && /^F1[3-9]$/.test(event.code)) {
    return macSwitches[Number(event.code.slice(1)) - 13]
  }
}

// Merge the focused Windows modifier switches with the viewer's normal DOM
// stream before shortcut translation. Never use the PC's Caps LED as Mac state.
function macPhysicalKeys(send, notice) {
  const held = new Set(), intercepted = new Set()
  const flagFor = require('./shortcuts.js').inputModFlag
  const pressed = prefix => held.has(prefix + 'Left') || held.has(prefix + 'Right')
  let caps = false, timer, used = false, refresh
  function cancelCaps() {
    clearTimeout(timer)
    timer = undefined
    used = false
  }
  function reset() {
    held.clear()
    intercepted.clear()
    cancelCaps()
  }
  function flags(event) {
    return {
      ctrlKey: pressed('Control') || !!event.ctrlKey,
      altKey: pressed('Alt') || !!event.altKey,
      metaKey: pressed('Meta') || !!event.metaKey,
      shiftKey: pressed('Shift') || !!event.shiftKey
    }
  }
  function snapshot(event) {
    const { code, type, target, repeat, isComposing, isTrusted } = event
    if (!event.captured) {
      for (const key of held) {
        if (!intercepted.has(key) && !event[flagFor(key)]) held.delete(key)
      }
    }
    if (flagFor(code)) {
      if (type === 'keydown') {
        held.add(code)
        if (event.captured) intercepted.add(code)
      } else {
        held.delete(code)
        intercepted.delete(code)
      }
    }
    const locked = caps
    return { code, type, target, repeat, isComposing, isTrusted, ...flags(event),
      captured: !!event.captured,
      getModifierState: name => name === 'CapsLock' ? locked : !!event.getModifierState?.(name),
      preventDefault: () => event.preventDefault?.(),
      stopImmediatePropagation: () => event.stopImmediatePropagation?.() }
  }
  function lock(value) {
    caps = value
    refresh?.()
    notice(caps ? '远端大写已开启' : '远端大写已关闭')
  }
  function handleCaps(event) {
    if (event.code !== 'CapsLock') return false
    if (event.type === 'keydown') {
      if (!event.repeat && timer === undefined && !used && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
        timer = setTimeout(() => {
          timer = undefined
          used = true
          lock(!caps)
        }, 500)
      }
    } else {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
        if (caps) lock(false)
        else send(['ControlLeft','Space'])
      }
      used = false
    }
    return true
  }
  function isCommand(event, mapper, key) {
    const mods = [...held]
    if (mods.length !== 1 || event.shiftKey) return false
    const [mod] = mods
    const mapped = mapper.translate([mod, key])
    if (mapped.length !== 2 || mapped[1] !== key) return false
    return mapped[0].startsWith('Meta') || (mapped[0] === 'AltLeft' && mapper.mode() !== 'native')
  }
  return { snapshot, flags, reset, handleCaps, cancelCaps,
    isPaste: (event,mapper) => isCommand(event,mapper,'KeyV'),
    isCopy: (event,mapper) => isCommand(event,mapper,'KeyC'),
    locked: () => caps, watchCaps(fn) { refresh = fn } }
}

if (typeof module !== 'undefined') module.exports = { macPhysicalKeys, modifierInput, modifierCode, macSwitches }
