// GUI regression: use a real VNC desktop, transfer modal, and SFTP client.
// Only the OS picker and clipboard use synthetic selections.
const assert = require('node:assert/strict')
const { clipboard, dialog } = require('electron')
const path = require('node:path')
const fs = require('node:fs/promises')
const { pathToFileURL } = require('node:url')
const { setTimeout:delay } = require('node:timers/promises')

module.exports = async function exercise({win,viewer,run,capture,fixture,until,emulateMac,profile,chord,mod}) {
  const cleanup = []
  const peer = await require('../fixtures/sftp-fixture.cjs').fixture({ after:f => cleanup.push(f) })
  const read = clipboard.read, choose = dialog.showOpenDialog, ask = dialog.showMessageBox
  const other = path.join(peer.folder,'说明 ABC.txt')
  await fs.writeFile(other,'LinkDesk')
  const files = [peer.file, other]
  const shared = path.join(profile,'shared')
  await fs.mkdir(shared,{recursive:true})
  const picker = []
  let prompts = 0
  const focus = async () => {
    win.focus()
    await run(win,"document.querySelector('.input-overlay').focus()")
    await until(() => win.isFocused(), 'focused session')
  }
  const paste = async () => {
    await focus()
    for (const [type,keyCode,modifiers] of [
      ['keyDown','Control',['control','isLeft']],['keyDown','V',['control']],
      ['keyUp','V',['control']],['keyUp','Control',['isLeft']]
    ]) win.webContents.sendInputEvent({type,keyCode,modifiers})
  }
  const modal = async () => {
    let dialog
    await until(async () => {
      dialog = win.getChildWindows().find(w => !w.isDestroyed() && w.isVisible())
      if (!dialog && await viewer("return !!ui('file-state').textContent && ui('file-state').textContent !== '准备中…' && !ui('file-state').textContent.startsWith('已')")) {
        throw Error(await viewer("return ui('file-state').textContent"))
      }
      return dialog && run(dialog, "document.documentElement.dataset.ready === '1'")
    }, 'transfer confirmation')
    assert.equal(await run(dialog,"document.querySelectorAll('#files li').length"),2)
    assert.equal(await run(dialog,"document.getElementById('password').value"),'')
    return dialog
  }
  const submit = async d => {
    await run(d,"document.getElementById('send').click()").catch(()=>{})
    await until(() => d.isDestroyed(),'submit modal')
    await until(async () => {
      const text = await viewer("return ui('file-state').textContent")
      if (!text || text === '准备中…' || text.startsWith('1/') || text.startsWith('2/')) return false
      assert.match(text,/^已(发送|复制)/)
      return true
    },'transfer complete')
  }
  try {
    dialog.showOpenDialog = async (_win,options) => {
      picker.push(options.properties.join(','))
      return {canceled:false,filePaths:options.properties.includes('openFile') ? files : [shared]}
    }
    dialog.showMessageBox = async (_win,options) => {
      assert.ok(options.detail.includes(peer.fingerprint))
      prompts++
      return {response:1}
    }
    await paste()
    await until(() => fixture.keys.length >= 4,'normal paste replay')
    assert.deepEqual(fixture.keys.splice(0),chord(mod).map(key=>({...key,keysym:key.keysym===99?118:key.keysym})))
    const uriList = files.map(f => pathToFileURL(f).href).join('\r\n')
    clipboard.read = async () => [{types:['text/uri-list'], getType:async () => new Blob([uriList])}]
    if (!emulateMac) {
      await viewer("ui('send-files').click()")
      const d = await modal()
      assert.deepEqual(picker,['openFile,multiSelections'])
      await run(d,"document.getElementById('port').value='" + peer.input.port + "';document.getElementById('username').value='tester';document.getElementById('password').value='test-value';document.getElementById('remember').click()")
      await submit(d)
      assert.deepEqual(peer.remote.get('Downloads/试传.bin'),peer.bytes)
      assert.equal(peer.remote.get('Downloads/说明 ABC.txt').toString(),'LinkDesk')
      assert.equal(prompts,1)
      assert.equal(await viewer("return ui('forget-transfer').hidden"),false)
    }
    await paste()
    const d = await modal()
    await delay(100)
    assert.ok(!fixture.keys.some(key=>key.keysym === 118),'must not paste stale remote content')
    if (emulateMac) assert.deepEqual(fixture.keys,[],'no extra ctrl for a mapped paste')
    fixture.keys.length = 0
    if (emulateMac) {
      assert.deepEqual(picker,[])
      await run(d,"document.getElementById('shared').click();document.getElementById('choose').click()")
      await until(() => run(d,"!document.getElementById('send').disabled"), 'choose share')
      await capture(d,'file-share')
    } else {
      await capture(d,'file-send')
      assert.ok(await run(d,"document.getElementById('remember').checked"))
    }
    await submit(d)
    if (emulateMac) {
      assert.deepEqual(await fs.readFile(path.join(shared,'试传.bin')),peer.bytes)
      assert.deepEqual(picker,['openDirectory,createDirectory'])
      await viewer("if(ui('bar').hidden)ui('handle').click();ui('tools').click();ui('sheet').querySelector('[data-page=share]').click()")
      await capture(win,'file-tools')
      await viewer("ui('sheet').querySelector('[data-file=paste]').click()")
      const again = await modal()
      assert.ok(await run(again,"document.getElementById('shared').checked"))
      await submit(again)
      assert.deepEqual(await fs.readFile(path.join(shared,'试传 (1).bin')),peer.bytes)
      assert.equal(picker.length,1)
      await viewer("ui('dismiss').click()")
    } else {
      assert.deepEqual(peer.remote.get('Downloads/试传 (1).bin'),peer.bytes)
      assert.equal(prompts,1)
      assert.deepEqual(peer.auth,['password','password'])
    }
    assert.doesNotMatch(await fs.readFile(path.join(profile,'devices.json'),'utf8'),/test-value|试传\.bin|说明 ABC\.txt/i)
    await focus()
    await delay(80)
    fixture.keys.length = 0
    console.log('PASS',emulateMac?'mapped paste, shared destination and multi-file button':'file picker first, SFTP, Ctrl+V, session cache and byte comparison')
  } finally {
    clipboard.read = read
    dialog.showOpenDialog = choose
    dialog.showMessageBox = ask
    for (const child of win.getChildWindows()) child.destroy()
    for (const done of cleanup.reverse()) await done()
  }
}
