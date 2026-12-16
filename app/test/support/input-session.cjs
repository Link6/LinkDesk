const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')

// Invoked by the Electron smoke test while the loopback fixture is using
// the Windows-to-Mac layout. No OS clipboard reads or native IME needed.
module.exports = async function checkInputSession({ win, viewer, sendControlC, fixture, until, atHome, profile, inputSave }) {
  const device = async () => (await atHome('window.desktop.snapshot()')).recent[0]
  async function mode(name) {
    await viewer(`
      if (ui('input-panel').hidden) ui('input-tools').click()
      ui('input-tab-mode').click()
      ui('input-page-mode').querySelector('[data-mode=${name}]').click()
    `)
    await until(async () => (await device()).options?.keyMode === name, 'save keyboard mode ' + name)
    await until(() => viewer("return ui('smart').getAttribute('aria-pressed') === '" +
      String(name !== 'native') + "'"), 'apply keyboard mode ' + name)
  }
  async function close() {
    await viewer("ui('input-panel').querySelector('.it-close').click()")
    await until(() => viewer("return document.activeElement === document.querySelector('.input-overlay')"),
      'restore remote focus')
  }
  async function expectChord(modifier, key) {
    await until(() => fixture.keys.length >= 4, 'keyboard mode output')
    assert.deepEqual(fixture.keys.splice(0), [
      {down:true, keysym:modifier}, {down:true, keysym:key},
      {down:false, keysym:key}, {down:false, keysym:modifier}
    ])
  }

  win.focus()
  fixture.keys.length = 0
  await mode('developer')
  await close()
  sendControlC(win)
  await expectChord(0xffe3, 99) // Ctrl+C
  await mode('custom')
  const previousSave = inputSave()
  await viewer(`
    const form = ui('input-page-mode')
    const target = form.querySelectorAll('.it-chord select')[1]
    target.value = 'KeyZ'
    target.dispatchEvent(new Event('change', { bubbles:true }))
    form.querySelector('.it-edit .it-primary').click()
  `)
  // Wait for the real IPC handler to finish before opening the profile.
  await until(() => inputSave() !== previousSave, 'custom shortcut save reply')
  const { error, bindings } = inputSave()
  assert.ok(!error, error)
  const shortcut = { from:'ControlLeft+KeyC', to:['MetaLeft','KeyZ'] }
  assert.deepEqual(bindings, [shortcut], 'custom shortcut sent by the viewer')
  // The home snapshot omits bindings. Check the disposable profile directly.
  const id = (await device()).id
  async function savedDevice() {
    const { recent } = JSON.parse(await fs.readFile(path.join(profile, 'devices.json'), 'utf8'))
    return recent.find(record => record.id === id)
  }
  assert.deepEqual((await savedDevice())?.input?.bindings, [shortcut], 'custom shortcut persisted on disk')
  assert.equal(Object.hasOwn(await device(), 'input'), false)
  await close()
  sendControlC(win)
  await expectChord(0xffeb, 122) // Command+Z
  await viewer(`
    ui('keyboard').click()
    for (const code of ['ControlLeft','KeyC']) ui('keys').querySelector('[data-code=' + code + ']').click()
  `)
  await expectChord(0xffeb, 122)
  sendControlC(win)
  await expectChord(0xffeb, 122) // the open soft keyboard must not disable mappings
  await viewer("ui('keyboard').click()")
  await mode('native')

  const composition = await viewer(`
    ui('input-tab-text').click()
    const draft = ui('input-draft')
    draft.dispatchEvent(new CompositionEvent('compositionstart'))
    draft.value = '你好\\n第二行 🐬'
    draft.dispatchEvent(new Event('input'))
    draft.dispatchEvent(new KeyboardEvent('keydown', {code:'Enter',ctrlKey:true,isComposing:true,bubbles:true}))
    const disabled = ui('input-submit').disabled
    draft.dispatchEvent(new CompositionEvent('compositionend'))
    return [disabled, ui('input-submit').disabled, draft.value]
  `)
  assert.deepEqual(composition,[true,false,'你好\n第二行 🐬'])
  await close()
  await viewer("ui('input-tools').click()")
  assert.equal(await viewer("return ui('input-draft').value"), composition[2])
  await viewer("ui('input-release').click()")
  assert.equal(await viewer("return ui('input-panel').hidden"), true)
  assert.equal(fixture.keys.length, 0)
  assert.equal(JSON.stringify(await savedDevice()).includes('第二行'), false)
}
