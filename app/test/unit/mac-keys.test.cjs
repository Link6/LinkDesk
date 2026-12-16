const test = require('node:test')
const assert = require('node:assert/strict')
const { macPhysicalKeys } = require('../../shared/input/mac-keys.js')
const { createShortcutMapper } = require('../../shared/input/shortcuts.js')
const { physicalCode, physicalRoute } = require('../../../zdesk/frontend/src/keyRoute.ts')

function setup(mode) {
  const log = []
  const keys = macPhysicalKeys(codes => log.push(codes), () => {})
  const wire = (code, down) => log.push((down ? '+' : '-') + physicalCode(code, physicalRoute(false,true,true,mode)))
  const mapper = createShortcutMapper(wire, codes => log.push(codes))
  mapper.configure(mode)
  function press(code, down, captured = true) {
    const event = keys.snapshot({ code, captured, type:down ? 'keydown' : 'keyup', isTrusted:!captured })
    if (!mapper.handle(event) && !keys.handleCaps(event)) wire(code, down)
    return event
  }
  return { keys, log, mapper, press }
}

test('captured Win and Alt preserve modifier lifetimes through repeated Tab presses', () => {
  for (const mode of ['native','office','developer','custom']) {
    for (const mod of ['MetaLeft','AltLeft','AltRight']) {
      const {press, log} = setup(mode)
      press(mod,true)
      for (let n = 0; n < 2; n++) {
        press('Tab',true,false)
        press('Tab',false,false)
      }
      press(mod,false)
      const key = mode === 'native' || mod === 'AltRight' ? mod : mod === 'MetaLeft' ? 'MetaRight' : 'MetaLeft'
      assert.deepEqual(log,['+'+key,'+Tab','-Tab','+Tab','-Tab','-'+key])
    }
  }
})

test('file inspection follows Command+V only, preserving both native Controls and right Ctrl in office', () => {
  for (const mode of ['native','office','developer','custom']) {
    for (const mod of ['ControlLeft','ControlRight','MetaLeft','AltLeft','AltRight']) {
      const { keys, mapper, press } = setup(mode)
      press(mod,true)
      const paste = keys.snapshot({ code:'KeyV', type:'keydown', isTrusted:true })
      assert.equal(keys.isCopy({...paste,code:'KeyC'},mapper),keys.isPaste(paste,mapper))
      assert.equal(keys.isPaste(paste,mapper), mod === 'MetaLeft' ||
        (mode !== 'native' && mod === 'AltLeft') || (mode === 'office' && mod === 'ControlLeft'))
    }
  }
})

test('Caps tap, hold, repeat, blur, host Caps independence and unlock', t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const { keys, press, log } = setup('native')
  const tap = () => { press('CapsLock',true); press('CapsLock',false) }
  tap()
  press('CapsLock',true)
  t.mock.timers.tick(499)
  assert.equal(keys.locked(),false)
  t.mock.timers.tick(1)
  press('CapsLock',true)
  t.mock.timers.tick(501)
  press('CapsLock',false)
  assert.equal(keys.locked(),true)
  assert.equal(keys.snapshot({code:'KeyA'}).getModifierState('CapsLock'),true)
  tap()
  assert.equal(keys.snapshot({code:'KeyA',getModifierState:()=>true}).getModifierState('CapsLock'),false)
  press('CapsLock',true)
  keys.reset()
  t.mock.timers.tick(501)
  press('CapsLock',false)
  assert.equal(keys.locked(),false)
  assert.deepEqual(log,[['ControlLeft','Space']])
})
