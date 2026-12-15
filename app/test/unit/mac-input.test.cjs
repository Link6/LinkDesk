const test = require('node:test')
const assert = require('node:assert/strict')
const { setImmediate: tick } = require('node:timers/promises')
const { createShortcutMapper } = require('../../shared/input/shortcuts.js')
const { Event, KeyboardEvent } = require('../support/renderer.cjs')
const { mountInputTools } = require('../../frontend/src/viewer/InputPanel.jsx')

// Exercise the real input panel with a local shadow root. No Electron process,
// OS input, system clipboard or actual remote connection is involved.
function mount({ macHost = true, isMac = false, confirm = async () => ({ ok:true }) } = {}) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = host.attachShadow({mode:'open'})
  root.innerHTML = '<button id="input-tools"></button><button id="more"></button><div id="input-held" hidden></div><section id="input-panel" hidden></section>'
  const ui = id => root.getElementById(id)
  const find = text => [...root.querySelectorAll('button, strong')].find(n => n.textContent === text)
  let opened = 0
  ui('more').onclick = () => { opened++ }
  const sent = [], drafts = [], keys = [], saved = []
  const keyboard = { reset() {}, setTranslate(fn) { this.translate = fn }, setCombos() {} }
  const panel = mountInputTools(root, {
    macHost, isMac, supportsMapping: !macHost && isMac, keyboard,
    mapper: createShortcutMapper(() => assert.fail('unexpected physical key translation')),
    send(codes) { keys.push(codes); return true },
    sendText(text) { sent.push(text); return confirm() },
    onDraft: pending => drafts.push(pending), active: () => true,
    preferences: {mode:'office'}, save: prefs => saved.push(prefs),
    focusSurface() {}, notice() {}, surface() {}
  })
  const draft = ui('input-draft')
  function enter(flags) {
    return !draft.dispatchEvent(new KeyboardEvent('keydown', {code:'Enter', bubbles:true, cancelable:true, ...flags}))
  }
  return {panel, ui, find, opened: () => opened, saved, keyboard, keys, draft, drafts, sent, enter}
}

test('Mac Command+Enter respects IME composition, ignores unrelated keys and submits at most once', async () => {
  const {panel, ui, draft, drafts, sent, enter} = mount()
  panel.open('text')
  draft.dispatchEvent(new Event('compositionstart'))
  draft.value = '今天\n你好 🐬'
  draft.dispatchEvent(new Event('input'))
  assert.equal(enter({metaKey:true}), false)
  draft.dispatchEvent(new Event('compositionend'))
  for (const flags of [{}, {ctrlKey:true}, {metaKey:true, shiftKey:true}, {metaKey:true, altKey:true},
    {metaKey:true, ctrlKey:true}, {metaKey:true, isComposing:true}, {metaKey:true, repeat:true}]) {
    assert.equal(enter(flags), false)
  }
  assert.equal(sent.length, 0)
  assert.equal(enter({metaKey:true}), true)
  enter({metaKey:true})
  assert.ok(ui('input-submit').disabled)
  assert.deepEqual(sent, ['今天\n你好 🐬'])
  await tick()
  assert.equal(draft.value, '')
  assert.deepEqual(drafts, [true, false])
})

test('Mac draft survives missing confirmation and Windows retains Ctrl+Enter', async () => {
  for (const macHost of [true, false]) {
    const {panel, draft, sent, drafts, enter} = mount({macHost, confirm: async () => undefined})
    panel.open('text')
    draft.value = '本地草稿'
    draft.dispatchEvent(new Event('input'))
    assert.equal(enter({metaKey:!macHost, ctrlKey:macHost}), false)
    assert.equal(enter({metaKey:macHost, ctrlKey:!macHost}), true)
    await tick()
    assert.deepEqual(sent, ['本地草稿'])
    assert.deepEqual(drafts, [true])
    assert.equal(draft.value, '本地草稿')
    assert.equal(draft.readOnly, false)
  }
})

test('Mac host uses one Command translator and the on-screen shortcuts always target the guest OS', () => {
  for (const isMac of [true, false]) {
    const {panel, find, opened, keys, keyboard} = mount({isMac})
    panel.open('mode')
    assert.ok(find(isMac ? 'Mac 原生键位' : 'Mac 按键转换'))
    assert.equal(find('办公'), undefined)
    find('打开会话选项')?.click()
    assert.equal(opened(), isMac ? 0 : 1)
    assert.deepEqual(keyboard.translate(['ControlLeft','KeyC']), ['ControlLeft','KeyC'])
    panel.open('quick')
    find('复制').click()
    assert.deepEqual(keys, [[isMac ? 'MetaLeft' : 'ControlLeft', 'KeyC']])
  }
})

test('Mac quick edits preserve saved keyboard preference and Windows retains its Ctrl mapper', () => {
  const {panel, find, saved} = mount()
  panel.open('quick')
  find('编辑').click()
  find('移除').click()
  assert.equal(saved[0].mode, 'office')
  assert.equal(saved[0].quick.includes('copy'), false)
  const windows = mount({macHost:false, isMac:true})
  assert.ok(windows.find('办公'))
  assert.deepEqual(windows.keyboard.translate(['ControlLeft','KeyC']), ['MetaLeft','KeyC'])
})

test('custom bindings, gestures and quick actions survive switching React panel tabs', async () => {
  const {panel, ui, find, saved, keyboard} = mount({ macHost:false, isMac:true })
  panel.open('mode')
  find('自定义').click()
  const mode = ui('input-page-mode')
  mode.querySelectorAll('.it-chord select')[1].value = 'KeyZ'
  find('添加规则').click()
  assert.deepEqual(keyboard.translate(['ControlLeft','KeyC']), ['MetaLeft','KeyZ'])
  ui('input-tab-gestures').click()
  const gestures = ui('input-page-gestures')
  gestures.querySelector('input').click()
  const select = gestures.querySelector('select')
  select.value = 'copy'
  select.dispatchEvent(new Event('change', { bubbles:true }))
  ui('input-tab-quick').click()
  find('编辑').click()
  find('移除').click()
  find('添加').click()
  await tick()
  assert.equal(saved.at(-1).quick.length, 8)
  assert.equal(saved.at(-1).gestureEnabled, true)
  assert.equal(saved.at(-1).gestures.left, 'copy')
  assert.deepEqual(saved.at(-1).bindings, [{from:'ControlLeft+KeyC', to:['MetaLeft','KeyZ']}])
})
