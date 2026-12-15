// Windows keyboard, Mac target. The caller scopes events to the focused
// remote surface. The right Ctrl is always available for literal Ctrl+C etc.
// Replay only deferred physical modifiers through the surface. Resolved
// shortcuts already name guest keys and share the soft keyboard's channel.
function createShortcutMapper(emit, sendChord) {
  const command = new Set([
    ...[...'ABCDFGIKLNOPRSTUVWXZ'].map(letter => 'Key' + letter),
    ...[...'0123456789'].map(digit => 'Digit' + digit),
    'Equal', 'Minus'
  ])
  const option = new Set(['ArrowLeft', 'ArrowRight', 'Backspace', 'Delete'])
  function shortcut(event) {
    const { code } = event
    if (event.altKey || event.metaKey || event.isComposing || event.getModifierState?.('AltGraph')) return
    if (command.has(code)) return ['MetaLeft', code]
    // The right Option key is also available on the soft keyboard.
    if (option.has(code)) return ['AltRight', code]
    if (code === 'Home') return ['MetaLeft', 'ArrowUp']
    if (code === 'End') return ['MetaLeft', 'ArrowDown']
    if (code === 'KeyY' && !event.shiftKey) return ['MetaLeft', 'ShiftLeft', 'KeyZ']
  }

  // Defer left Ctrl until the next key or mouse action determines its role.
  // A single physical hold can alternate between mapped and native chords.
  let left = 'up' // up | pending | native | mapped
  let right = false
  const consumed = new Set()

  function flags(event) {
    return {
      ctrlKey: left === 'native' || right,
      shiftKey: !!event.shiftKey, altKey: !!event.altKey, metaKey: !!event.metaKey,
      caps: !!event.getModifierState?.('CapsLock'), repeat: false
    }
  }

  function setLeft(next, event) {
    const wasNative = left === 'native'
    left = next
    if (wasNative !== (next === 'native')) emit('ControlLeft', next === 'native', flags(event))
  }

  function checkControl(event) {
    if (!event.ctrlKey) {
      right = false
      setLeft('up', event)
    }
  }

  function handlePointer(event) {
    checkControl(event)
    // A trackpad pinch can set ctrlKey on a wheel event with no physical Ctrl.
    if (left !== 'up') setLeft('native', event)
  }

  function handle(event) {
    const { code, repeat } = event
    const down = event.type === 'keydown'
    if (code === 'ControlLeft') {
      if (down) {
        if (left === 'up') left = 'pending'
      } else {
        if (left === 'up') return false
        if (left === 'pending') setLeft('native', event) // bare Ctrl
        setLeft('up', event)
      }
      return true
    }
    if (code === 'ControlRight') right = down
    checkControl(event)
    if (!down) return consumed.delete(code)
    if (code === 'ShiftLeft' || code === 'ShiftRight') return false

    // If the original press went through, its repeats and release must too.
    // Conversely, lifting Ctrl before the letter must not type stray letters.
    if (!repeat) consumed.delete(code)
    if (left !== 'up' && !right && (!repeat || consumed.has(code))) {
      const codes = shortcut(event)
      if (codes) {
        setLeft('mapped', event)
        consumed.add(code)
        sendChord(codes, !!event.getModifierState?.('CapsLock'))
        return true
      }
    }
    if (consumed.has(code)) return true
    if (left !== 'up') setLeft('native', event)
    return false
  }

  function reset() {
    right = false
    setLeft('up', {})
    consumed.clear()
  }
  let mode = 'office', alternate, observe
  function configure(next, bindings = []) {
    resetAll()
    mode = next
    alternate = mode === 'custom' || mode === 'developer'
      ? createChordMapper(emit, sendChord, mode === 'developer' ? terminalBindings : bindings)
      : null
  }
  function resetAll() {
    reset()
    alternate?.reset()
  }
  function translate(codes) {
    if (mode === 'native') return codes
    if (alternate) return alternate.translate(codes) || codes
    const mods = codes.slice(0, -1)
    if (!mods.includes('ControlLeft') || mods.some(code => code !== 'ControlLeft' && !code.startsWith('Shift'))) return codes
    const shift = mods.filter(code => code.startsWith('Shift'))
    const converted = shortcut({ code: codes.at(-1), shiftKey: !!shift.length })
    return converted ? [...shift, ...converted] : codes
  }
  return {
    consumePaste() {
      if (left === 'pending') left = 'mapped'
      alternate?.consumePaste()
    },
    handle(event) {
      observe?.(event)
      if (mode === 'native') return false
      return (alternate?.handle || handle)(event)
    },
    handlePointer(event) { (alternate?.handlePointer || handlePointer)(event) },
    reset: resetAll, configure, translate, mode: () => mode,
    watchModifiers(callback) { observe = callback }
  }
}

// Terminal shortcuts leave unshifted Ctrl combinations (including Ctrl+C
// and Ctrl+Z) untouched. The text editor uses the same rules on soft keys.
const terminalBindings = [...'CVF'].map(letter => ({
  from: 'ControlLeft+ShiftLeft+Key' + letter, to: ['MetaLeft', 'Key' + letter]
}))
const inputModFlags = { Control: 'ctrlKey', Shift: 'shiftKey', Alt: 'altKey', Meta: 'metaKey' }
const inputModOrder = ['ControlLeft', 'AltLeft', 'ShiftLeft', 'MetaLeft']
const inputKeyCodes = [
  ...[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(key => 'Key' + key),
  ...[...'0123456789'].map(key => 'Digit' + key),
  'Tab', 'Space', 'Enter', 'Escape', 'Backspace', 'Delete', 'Home', 'End',
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Insert',
  'Equal', 'Minus', 'Slash', 'Backslash', 'Semicolon', 'Quote', 'Backquote', 'Comma',
  'Period', 'BracketLeft', 'BracketRight', ...Array.from({length: 12}, (_, i) => 'F' + (i + 1)),
  'ContextMenu', 'Pause', 'PrintScreen', 'ScrollLock', 'NumLock', 'CapsLock',
  'NumpadEnter', 'NumpadMultiply', 'NumpadAdd', 'NumpadSubtract', 'NumpadDecimal', 'NumpadDivide',
  ...[...'0123456789'].map(key => 'Numpad' + key)
]
const inputModFlag = code => inputModFlags[/^(Control|Meta|Alt|Shift)(Left|Right)$/.exec(code)?.[1]]

function shortcutName(codes) {
  const mods = codes.slice(0, -1).map(code => code === 'ShiftRight' ? 'ShiftLeft' : code)
  if (mods.some(code => !inputModOrder.includes(code)) || !inputKeyCodes.includes(codes.at(-1))) return
  return [...inputModOrder.filter(code => mods.includes(code)), codes.at(-1)].join('+')
}

function validateBindings(value) {
  if (!Array.isArray(value)) return []
  const valid = new Map()
  for (const row of value.slice(0, 64)) {
    if (typeof row?.from !== 'string' || row.from.length > 80 || !Array.isArray(row.to) ||
        !row.to.length || row.to.length > 5 || !row.to.every(code => typeof code === 'string')) continue
    const from = shortcutName(row.from.split('+'))
    const modifiers = row.to.slice(0, -1)
    if (from !== row.from || from === 'F11' || from === 'ControlLeft+AltLeft+F12' || !inputKeyCodes.includes(row.to.at(-1)) ||
        modifiers.some(code => !['ControlLeft', 'AltRight', 'ShiftLeft', 'MetaLeft'].includes(code)) ||
        new Set(modifiers).size !== modifiers.length) continue
    valid.set(from, { from, to: [...row.to] })
  }
  return [...valid.values()]
}

// A custom chord can replace all modifiers, including a physical Shift.
// Hold them until a key/pointer establishes which ones should go out. Release
// previously forwarded modifiers before each substitution. The next original
// key or pointer restores only the modifiers still held on the local keyboard.
function createChordMapper(emit, sendChord, bindings) {
  const table = new Map(validateBindings(bindings).map(({ from, to }) => [from, to]))
  const held = new Set(), forwarded = new Set(), used = new Set(), consumed = new Set()
  const translate = codes => table.get(shortcutName(codes))?.slice()
  function send(code, down, event) {
    if (down) forwarded.add(code)
    else forwarded.delete(code)
    const flags = { caps: !!event.getModifierState?.('CapsLock') }
    for (const flag of Object.values(inputModFlags)) flags[flag] = false
    for (const key of forwarded) flags[inputModFlag(key)] = true
    emit(code, down, flags)
  }
  function release(event) {
    for (const code of [...forwarded].reverse()) send(code, false, event)
  }
  function flush(event) {
    for (const code of held) {
      used.add(code)
      if (!forwarded.has(code)) send(code, true, event)
    }
  }
  function recover(event, except) {
    for (const code of held) {
      if (code === except || event[inputModFlag(code)] !== false) continue
      held.delete(code)
      used.delete(code)
      if (forwarded.has(code)) send(code, false, event)
    }
  }
  function handle(event) {
    const { code, repeat } = event
    const down = event.type === 'keydown'
    recover(event, code)
    if (inputModFlag(code)) {
      if (down) held.add(code)
      else if (!held.has(code)) return false
      else {
        if (!used.has(code)) flush(event)
        if (forwarded.has(code)) send(code, false, event)
        held.delete(code)
        used.delete(code)
      }
      return true
    }
    if (!down) return consumed.delete(code)
    if (!repeat) consumed.delete(code)
    if (!repeat || consumed.has(code)) {
      // Do not treat a chord started in another window as a bare shortcut.
      const incomplete = Object.values(inputModFlags).some(flag =>
        event[flag] && ![...held].some(key => inputModFlag(key) === flag))
      const mapped = !incomplete && !event.isComposing && !event.getModifierState?.('AltGraph') &&
        translate([...held, code])
      if (mapped) {
        release(event)
        for (const key of held) used.add(key)
        consumed.add(code)
        sendChord(mapped, !!event.getModifierState?.('CapsLock'))
        return true
      }
    }
    if (consumed.has(code)) return true
    flush(event)
    return false
  }
  return {
    handle, translate,
    consumePaste() { for (const code of held) used.add(code) },
    handlePointer(event) { recover(event); flush(event) },
    reset() { release({}); held.clear(); used.clear(); consumed.clear() }
  }
}

if (typeof module !== 'undefined') module.exports = {
  createShortcutMapper, validateBindings, inputKeyCodes, inputModOrder, shortcutName, inputModFlag
}
