const test = require('node:test')
const assert = require('node:assert/strict')
const { createShortcutMapper } = require('../../shared/input/shortcuts.js')
const { sendResolvedCombo } = require('../../../zdesk/frontend/src/keyRoute.ts')

function keyboard() {
  const held = new Set()
  const output = []
  const synthetic = []
  const chords = []
  function send(code, down) { output.push((down ? '+' : '-') + code) }
  const mapper = createShortcutMapper((code, down, flags) => {
    synthetic.push({ code, down, ...flags })
    send(code, down)
  }, (codes, caps) => {
    chords.push({ codes, caps })
    sendResolvedCombo(codes, caps, key => send(key.code, key.pressed))
  })
  const pressed = prefix => held.has(prefix + 'Left') || held.has(prefix + 'Right')
  function key(code, down, options = {}) {
    const repeat = down && held.has(code)
    if (down) held.add(code)
    else held.delete(code)
    const captured = mapper.handle({
      code, type: down ? 'keydown' : 'keyup', repeat,
      ctrlKey: pressed('Control'), metaKey: pressed('Meta'), altKey: pressed('Alt'),
      shiftKey: pressed('Shift'), ...options
    })
    if (!captured) send(code, down)
  }
  return {
    mapper, output, synthetic, chords, held,
    down: (code, options) => key(code, true, options),
    up: code => key(code, false),
    tap(code, options) { key(code, true, options); key(code, false) }
  }
}

const command = key => ['+MetaLeft', '+' + key, '-' + key, '-MetaLeft']
test('Ctrl editing, document and browser shortcuts use Command without a Ctrl tap', () => {
  const k = keyboard()
  k.down('ControlLeft')
  const codes = ['KeyC', 'KeyV', 'KeyX', 'KeyA', 'KeyZ', 'KeyS', 'KeyF', 'KeyW', 'KeyT', 'Digit3', 'Equal', 'Minus']
  for (const code of codes) k.tap(code)
  k.up('ControlLeft')
  assert.deepEqual(k.output, codes.flatMap(command))
  assert.deepEqual(k.synthetic, [], 'final Command codes must never re-enter physical key handling')
  assert.deepEqual(k.chords.map(chord => chord.codes), codes.map(code => ['MetaLeft', code]))
})

test('redo adds synthetic Shift only for Ctrl+Y, and leaves physical Shift held', () => {
  const k = keyboard()
  k.down('ControlLeft')
  k.tap('KeyY')
  k.down('ShiftRight')
  k.tap('KeyZ')
  k.tap('KeyT')
  k.up('ControlLeft')
  k.up('ShiftRight')
  assert.deepEqual(k.output, [
    '+MetaLeft', '+ShiftLeft', '+KeyZ', '-KeyZ', '-ShiftLeft', '-MetaLeft',
    '+ShiftRight', ...command('KeyZ'), ...command('KeyT'), '-ShiftRight'
  ])
  assert.deepEqual(k.chords.map(chord => chord.codes.includes('ShiftLeft')), [true, false, false])
})

test('navigation uses Mac document and word boundaries without duplicating held Shift', () => {
  const k = keyboard()
  k.down('ShiftLeft')
  k.down('ControlLeft')
  const words = ['ArrowLeft', 'ArrowRight', 'Backspace', 'Delete']
  for (const code of words) k.tap(code)
  k.tap('Home')
  k.tap('End')
  k.up('ShiftLeft')
  k.up('ControlLeft')
  assert.deepEqual(k.output, [
    '+ShiftLeft', ...words.flatMap(key => ['+AltRight', '+' + key, '-' + key, '-AltRight']),
    ...command('ArrowUp'), ...command('ArrowDown'), '-ShiftLeft'
  ])
  assert.deepEqual(k.chords.slice(0, words.length).map(chord => chord.codes), words.map(code => ['AltRight', code]))
  assert.deepEqual(k.synthetic, [])
})

test('physical repeat translates once per event, Ctrl released first does not leak a letter', () => {
  const k = keyboard()
  k.down('ControlLeft')
  k.down('KeyC')
  k.down('KeyC', { getModifierState: name => name === 'CapsLock' })
  k.up('ControlLeft')
  k.down('KeyC')
  k.up('KeyC')
  k.tap('KeyC')
  assert.deepEqual(k.output, [...command('KeyC'), ...command('KeyC'), '+KeyC', '-KeyC'])
  assert.deepEqual(k.chords, [
    {codes:['MetaLeft','KeyC'], caps:false}, {codes:['MetaLeft','KeyC'], caps:true}
  ])
})

test('bare Ctrl and unmapped chords remain native, including after a mapped chord', () => {
  const k = keyboard()
  k.tap('ControlLeft')
  k.down('ControlLeft')
  k.tap('Tab')
  k.tap('KeyV')
  k.tap('Space')
  k.up('ControlLeft')
  assert.deepEqual(k.output, [
    '+ControlLeft', '-ControlLeft', '+ControlLeft', '+Tab', '-Tab', '-ControlLeft',
    ...command('KeyV'), '+ControlLeft', '+Space', '-Space', '-ControlLeft'
  ])
})

test('right Ctrl, AltGr, Win, IME composition and pre-existing key holds bypass mapping', () => {
  const k = keyboard()
  k.down('ControlRight')
  k.tap('KeyC')
  k.up('ControlRight')
  assert.deepEqual(k.output, ['+ControlRight', '+KeyC', '-KeyC', '-ControlRight'])
  k.down('KeyC')
  k.down('ControlLeft')
  k.down('KeyC')
  k.up('KeyC')
  for (const code of ['AltLeft', 'AltRight', 'MetaLeft', 'ControlRight']) {
    k.down(code)
    k.tap('KeyC')
    k.up(code)
  }
  k.tap('KeyV', { getModifierState: name => name === 'AltGraph' })
  k.tap('KeyF', { isComposing: true })
  k.up('ControlLeft')
  assert.deepEqual(k.synthetic.map(e => e.code), ['ControlLeft', 'ControlLeft'])
})

test('mouse actions get a real Ctrl, a trackpad pinch with no physical Ctrl does not', () => {
  const k = keyboard()
  k.mapper.handlePointer({ ctrlKey: true })
  assert.deepEqual(k.output, [])
  k.down('ControlLeft')
  k.mapper.handlePointer({ ctrlKey: true })
  k.mapper.handlePointer({ ctrlKey: true })
  assert.deepEqual(k.output, ['+ControlLeft'])
  k.tap('KeyA')
  k.up('ControlLeft')
  assert.deepEqual(k.output, ['+ControlLeft', '-ControlLeft', ...command('KeyA')])
})

test('lost Ctrl release, blur and a mode change release only forwarded Ctrl and clear state', () => {
  const k = keyboard()
  k.down('ControlLeft')
  k.mapper.handlePointer({ ctrlKey: true })
  k.held.clear()
  k.tap('KeyC')
  k.down('ControlLeft')
  k.down('KeyC')
  k.mapper.reset()
  k.held.clear()
  k.tap('KeyC')
  k.down('ControlLeft')
  k.tap('Tab')
  k.mapper.reset()
  k.mapper.reset()
  assert.deepEqual(k.output, [
    '+ControlLeft', '-ControlLeft', '+KeyC', '-KeyC', ...command('KeyC'),
    '+KeyC', '-KeyC', '+ControlLeft', '+Tab', '-Tab', '-ControlLeft'
  ])
})
