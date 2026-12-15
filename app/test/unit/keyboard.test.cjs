const test = require('node:test')
const assert = require('node:assert/strict')
const { MouseEvent } = require('../support/renderer.cjs')
const { mountKeyboard } = require('../../frontend/src/viewer/Keyboard.jsx')

function keyboard(isMac, accept = true) {
  const sent = []
  const panel = document.createElement('div')
  document.body.append(panel)
  const { reset } = mountKeyboard(panel, {
    isMac, send(codes) { sent.push(codes); return accept }, close() { panel.hidden = true }
  })
  const find = name => [...panel.querySelectorAll('*')].find(el => el.dataset.code === name || el.className === name || el.textContent === name)
  const press = (...names) => names.forEach(name => find(name).click())
  return { sent, press, reset, find, panel }
}

test('Mac keys keep focus and send selected modifiers once using right Alt for Option', () => {
  const { press, sent, find } = keyboard(true)
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  find('kb-box').dispatchEvent(down)
  assert.ok(down.defaultPrevented)
  press('Option', 'Cmd')
  assert.deepEqual(sent, [])
  assert.equal(find('AltRight').getAttribute('aria-pressed'), 'true')
  press('Escape', 'KeyC')
  assert.deepEqual(sent, [['AltRight', 'MetaLeft', 'Escape'], ['KeyC']])
  assert.equal(find('AltRight').getAttribute('aria-pressed'), 'false')
})

test('case lock is local to letters and leaves shortcuts and punctuation unchanged', () => {
  const { press, sent, find } = keyboard(true)
  press('CapsLock', 'KeyA', 'KeyB', 'ShiftLeft')
  assert.equal(find('KeyC').textContent, 'c')
  assert.equal(find('Digit1').textContent, '!')
  press('KeyC', 'MetaLeft', 'KeyZ', 'Digit1', 'ShiftRight', 'Slash')
  assert.deepEqual(sent, [
    ['ShiftLeft', 'KeyA'], ['ShiftLeft', 'KeyB'], ['KeyC'], ['MetaLeft', 'KeyZ'],
    ['Digit1'], ['ShiftRight', 'Slash']
  ])
})

test('cancelling, clearing, resetting and closing drop any pending modifier', () => {
  const { press, sent, reset, panel } = keyboard(false)
  press('AltLeft', 'AltLeft', 'Tab', 'ControlLeft', 'kb-clear', 'F12', 'CapsLock', 'MetaLeft')
  reset()
  press('KeyL', 'AltGr', 'kb-close')
  assert.equal(panel.hidden, true)
  press('ArrowUp')
  assert.deepEqual(sent, [['Tab'], ['F12'], ['KeyL'], ['ArrowUp']])
})

test('preset actions target the selected OS without adding pending modifiers', () => {
  for (const mac of [false, true]) {
    const { sent, press } = keyboard(mac)
    press('ShiftLeft', '切换应用', '搜索', '锁屏', '粘贴', 'KeyA')
    assert.deepEqual(sent, mac ? [
      ['MetaLeft', 'Tab'], ['MetaLeft', 'Space'], ['ControlLeft', 'MetaLeft', 'KeyQ'], ['MetaLeft', 'KeyV'], ['KeyA']
    ] : [
      ['AltLeft', 'Tab'], ['MetaLeft', 'KeyS'], ['MetaLeft', 'KeyL'], ['ControlLeft', 'KeyV'], ['KeyA']
    ])
  }
})

test('a declined send reports the failure and consumes one-shot keys', () => {
  const { press, find } = keyboard(false, false)
  press('ControlLeft', 'KeyC')
  assert.match(find('kb-status').textContent, /无法输入/)
  assert.equal(find('ControlLeft').getAttribute('aria-pressed'), 'false')
})
