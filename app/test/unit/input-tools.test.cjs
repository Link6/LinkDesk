const test = require('node:test')
const assert = require('node:assert/strict')
const { createShortcutMapper } = require('../../shared/input/shortcuts.js')
const { physicalCode, physicalRoute, sendResolvedCombo } = require('../../../zdesk/frontend/src/keyRoute.ts')
const { MacKeyboardTranslator } = require('../../../zdesk/frontend/src/macKeys.ts')
const { normalizeInput, inputActions, submitInputText, swipeDirection } = require('../../shared/input/input-tools.js')

function stream(mode, bindings) {
  const events = []
  const held = new Set()
  const send = (code, down) => events.push((down ? '+' : '-') + code)
  // Exercise both production paths. An actual Mac guest, unlike a plain VNC
  // fixture, requests the PC Alt/Win substitutions on the physical path.
  const route = physicalRoute(false, true, true, mode)
  const translator = new MacKeyboardTranslator()
  function physical(code, pressed, flags) {
    const key = {code, pressed, caps:!!flags.caps, meta:flags.metaKey}
    for (const value of translator.translate(key, route === 'commandToControl')) {
      send(physicalCode(value.code,route), value.pressed)
    }
  }
  const mapper = createShortcutMapper(physical, (codes, caps) =>
    sendResolvedCombo(codes, caps, key => send(key.code, key.pressed)))
  mapper.configure(mode, bindings)
  function key(code, down, extra = {}) {
    const repeat = down && held.has(code)
    if (down) held.add(code)
    else held.delete(code)
    const on = mod => held.has(mod + 'Left') || held.has(mod + 'Right')
    const event = {
      type: down ? 'keydown' : 'keyup', repeat, code,
      ctrlKey: on('Control'), altKey: on('Alt'), metaKey: on('Meta'), shiftKey: on('Shift'),
      ...extra
    }
    if (!mapper.handle(event)) physical(code, down, event)
  }
  return {
    events, mapper,
    down: code => key(code, true), up: code => key(code, false),
    tap(code, extra) { key(code, true, extra); key(code, false) }
  }
}

test('Windows to Mac sends mapped Ctrl chords exactly once as left Command', () => {
  const { down, up, tap, events, mapper } = stream('office')
  down('ControlLeft')
  for (const key of ['KeyC','KeyV','KeyZ']) tap(key)
  up('ControlLeft')
  const soft = []
  for (const key of ['KeyC','KeyV','KeyZ']) {
    sendResolvedCombo(mapper.translate(['ControlLeft',key]), false, event =>
      soft.push((event.pressed ? '+' : '-') + event.code))
  }
  assert.deepEqual(events,soft)
  assert.deepEqual(events, ['KeyC','KeyV','KeyZ'].flatMap(code => ['+MetaLeft','+'+code,'-'+code,'-MetaLeft']))
})

test('only physical Win becomes right Command and delayed modifiers keep their side', () => {
  for (const mode of ['office','developer','custom','native']) {
    const { down, up, tap, events } = stream(mode)
    for (const key of ['AltLeft','AltRight','MetaLeft','ControlRight']) {
      down(key)
      tap('KeyC')
      up(key)
    }
    const mods = mode === 'native' ? ['AltLeft','AltRight','MetaLeft','ControlRight'] :
      ['MetaLeft','AltRight','MetaRight','ControlRight']
    assert.deepEqual(events,mods.flatMap(key => ['+'+key,'+KeyC','-KeyC','-'+key]), mode)
  }
})

test('terminal mode keeps Ctrl+C and converts Ctrl+Shift+C without leaking Shift', () => {
  const { down, up, tap, events, mapper } = stream('developer')
  down('ControlLeft')
  tap('KeyC')
  down('ShiftRight')
  tap('KeyC')
  tap('KeyV')
  up('ControlLeft')
  up('ShiftRight')
  assert.deepEqual(events, [
    '+ControlLeft', '+KeyC', '-KeyC', '-ControlLeft',
    '+MetaLeft', '+KeyC', '-KeyC', '-MetaLeft',
    '+MetaLeft', '+KeyV', '-KeyV', '-MetaLeft'
  ])
  assert.deepEqual(mapper.translate(['ShiftLeft', 'ControlLeft', 'KeyC']), ['MetaLeft', 'KeyC'])
  assert.deepEqual(mapper.translate(['ControlLeft', 'KeyC']), ['ControlLeft', 'KeyC'])
})

test('custom bindings accept single keys and chords regardless of modifier order', () => {
  const { down, up, tap, events, mapper } = stream('custom', [
    {from:'F8', to:['ControlLeft', 'ArrowUp']},
    {from:'ControlLeft+ShiftLeft+KeyI', to:['MetaLeft', 'AltRight', 'KeyI']}
  ])
  tap('F8')
  down('ShiftLeft')
  down('ControlLeft')
  down('KeyI')
  up('ShiftLeft')
  down('KeyI')
  up('KeyI')
  up('ControlLeft')
  assert.deepEqual(events, [
    '+ControlLeft', '+ArrowUp', '-ArrowUp', '-ControlLeft',
    '+MetaLeft', '+AltRight', '+KeyI', '-KeyI', '-AltRight', '-MetaLeft'
  ])
  assert.deepEqual(mapper.translate(['F8']), ['ControlLeft', 'ArrowUp'])
  assert.deepEqual(mapper.translate(['F8']), ['ControlLeft', 'ArrowUp'])
})

test('custom bindings bypass IME, AltGr and right Ctrl, and release on pointer and blur', () => {
  const { down, up, tap, events, mapper } = stream('custom', [
    {from:'ControlLeft+KeyP', to:['MetaLeft','KeyC']}, {from:'KeyP', to:['MetaLeft','KeyV']}
  ])
  tap('KeyP', { isComposing: true })
  tap('KeyP', { getModifierState: name => name === 'AltGraph' })
  down('ControlRight')
  tap('KeyP')
  up('ControlRight')
  down('ControlLeft')
  mapper.handlePointer({ctrlKey:true})
  mapper.reset()
  mapper.reset()
  assert.deepEqual(events, [
    '+KeyP', '-KeyP', '+KeyP', '-KeyP',
    '+ControlRight', '+KeyP', '-KeyP', '-ControlRight', '+ControlLeft', '-ControlLeft'
  ])
})

test('single-key rules ignore existing modifiers held before the overlay gains focus', () => {
  const {tap,events} = stream('custom', [
    {from:'Numpad2', to:['MetaLeft','KeyS']}, {from:'F11',to:['KeyV']}
  ])
  tap('Numpad2', {ctrlKey:true})
  tap('Numpad2')
  tap('F11')
  assert.deepEqual(events, [
    '+Numpad2', '-Numpad2', '+MetaLeft', '+KeyS', '-KeyS', '-MetaLeft', '+F11', '-F11'
  ])
})

test('soft keys switch between mapped, native and office navigation chords', () => {
  const { mapper } = stream('office')
  assert.deepEqual(mapper.translate(['ControlLeft','KeyC']), ['MetaLeft','KeyC'])
  assert.deepEqual(mapper.translate(['ControlRight','KeyC']), ['ControlRight','KeyC'])
  assert.deepEqual(mapper.translate(['ControlLeft','ShiftRight','ArrowRight']), ['ShiftRight','AltRight','ArrowRight'])
  mapper.configure('native')
  assert.deepEqual(mapper.translate(['ControlLeft','KeyC']), ['ControlLeft','KeyC'])
})

test('saved input preferences are bounded, platform-specific and exclude drafts', () => {
  const data = normalizeInput({
    mode: 'custom', draft:'private text', quick:['switch','switch','start','constructor','screenshot','force'],
    gestureEnabled: 'false', gestures:{left:'off', right:'constructor', up:'search'},
    bindings:[
      {from:'F2',to:['KeyV']}, {from:'F2',to:['MetaLeft','KeyC'], secret:'private text'},
      {from:'F3',to:['ShiftLeft','ShiftLeft','KeyV']}, {from:'ShiftLeft',to:['KeyV']},
      {from:'ControlRight+KeyC',to:['KeyG']}, {from:'F5',to:['not-a-code']}
    ]
  })
  assert.deepEqual(data.quick,['switch','screenshot','force'])
  assert.equal(data.gestureEnabled,false)
  assert.deepEqual(data.bindings,[{from:'F2',to:['MetaLeft','KeyC']}])
  assert.deepEqual(data.gestures,{left:'off', right:'previous', up:'search', down:'switch'})
  assert.equal(JSON.stringify(data).includes('private text'),false)
  assert.equal(normalizeInput({mode:'unknown'}).mode,'office')
  assert.deepEqual(inputActions(false).next[1],['ControlLeft','MetaLeft','ArrowRight'])
  assert.deepEqual(inputActions(true).next[1],['ControlLeft','ArrowRight'])
})

test('gesture threshold and direction reject diagonal or accidental swipes', () => {
  assert.equal(swipeDirection(-100,10),'left')
  assert.equal(swipeDirection(60,1),'right')
  assert.equal(swipeDirection(2,-100),'up')
  assert.equal(swipeDirection(3,73),'down')
  assert.equal(swipeDirection(65,63),undefined)
  assert.equal(swipeDirection(0,55),undefined)
})

test('IME text is unchanged and only an affirmative gateway response confirms it', async () => {
  const message = '你好，世界\n  второй ряд 😀  '
  let calls = 0
  const success = async text => {
    calls++
    assert.equal(text,message)
    return {ok:true}
  }
  assert.ok((await submitInputText('',success)).error)
  assert.deepEqual(await submitInputText(message,success),{ok:true})
  assert.equal(calls,1)
  for (const result of [undefined, false, null, {}, {ok:false}]) {
    assert.ok((await submitInputText(message,async () => result)).error)
  }
  assert.equal((await submitInputText(message,async () => { throw Error('offline') })).error,'offline')
})
