// Exercise the actual file prompt and its restricted preload without contacting
// a machine, opening a system picker, or reading/writing a real file.
const { app, BrowserWindow, dialog } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { promptFiles } = require('../../electron/main/files/file-dialog.cjs')
const root = path.resolve(__dirname, '../..')
const cache = path.join(root, '.cache')
fs.mkdirSync(cache, { recursive: true })
app.setPath('userData', fs.mkdtempSync(path.join(cache, 'file-ui-')))
app.disableHardwareAcceleration()
require('../../scripts/build-ui.cjs').bundlePages(root)

async function check() {
  const parent = new BrowserWindow({ show: false })
  const errors = []
  const info = {
    name: '设计室 Mac',
    host: 'studio.local',
    mode: 'ard',
    bytes: 2048,
    files: ['说明.txt', '测试.png'],
    username: 'demo',
    port: 22,
    directory: 'Desktop',
    canRemember: true
  }
  async function open(patch) {
    const result = promptFiles(parent, { ...info, ...patch })
    const [win] = parent.getChildWindows()
    const web = win.webContents
    web.on('console-message', (event) => {
      if (event.level === 'error') errors.push(event.message)
    })
    const run = (script) =>
      web.executeJavaScript('(() => { const el = id => document.getElementById(id); ' + script + ' })()')
    await require('node:events').once(web, 'did-finish-load')
    for (let i = 0; i < 100 && !(await run("return document.documentElement.dataset.ready === '1'")); ++i) await delay(30)
    assert.deepEqual(errors, [])
    assert.equal(await run("return el('files').children.length"), 2)
    const capture = async (name) => {
      await delay(150)
      const image = await web.capturePage()
      fs.writeFileSync(path.join(cache, name + '.png'), image.resize({ width: win.getContentSize()[0] }).toPNG())
    }
    // The answer destroys the renderer. Return from executeJavaScript before
    // triggering that IPC and check the main process result instead.
    async function answer(script) {
      await run('setTimeout(() => { ' + script + ' }, 0)')
      return result
    }
    return { run, answer, capture }
  }
  const first = await open({ cached: true })
  await first.capture('file-sftp')
  assert.ok(await first.run("return el('remember').checked && !el('password').required"))
  await first.run("el('username').value = 'other'; el('username').dispatchEvent(new Event('input', {bubbles:true}))")
  assert.ok(await first.run("return !el('remember').checked && el('password').required"))
  await first.run("el('send').click()")
  assert.match(await first.run("return el('error').textContent"), /密码/)
  const sent = await first.answer("el('password').value = 'fixture'; el('remember').click(); el('send').click()")
  assert.deepEqual(sent, {
    method: 'sftp',
    username: 'other',
    port: 22,
    password: 'fixture',
    directory: 'Desktop',
    remember: true
  })

  const cached = await open({ cached: true })
  const reused = await cached.answer("el('send').click()")
  assert.equal(reused.password, '')

  const shared = await open({ canRemember: false })
  assert.ok(await shared.run("return el('remember').parentElement.hidden"))
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: ['/example/shared'] })
  await shared.run("el('shared').click(); el('choose').click()")
  for (let i = 0; i < 100 && (await shared.run("return el('send').disabled")); ++i) await delay(25)
  assert.equal(await shared.run("return el('folder').textContent"), '/example/shared')
  await shared.capture('file-shared')
  const copied = await shared.answer("el('send').click()")
  assert.deepEqual(copied, { method: 'shared', folder: '/example/shared' })

  const cancel = await open({ method: 'shared', folder: '/example/shared' })
  // A malformed response must neither confirm nor dismiss a live prompt.
  const stillOpen = await cancel.run(`
    window.fileDialog.answer(false)
    window.fileDialog.answer({ method:'shared', folder:'/not-a-choice' })
    window.fileDialog.answer({ method:'sftp', username:'demo', port:22, directory:'Desktop',
      password:'fixture', remember:'yes' })
    return window.fileDialog.details()
  `)
  assert.equal(stillOpen.folder, '/example/shared')
  const cancelled = await cancel.answer("window.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'}))")
  assert.equal(cancelled, null)
  assert.deepEqual(errors, [])
  parent.destroy()
  console.log('PASS file prompt, cached account, validation, shared folder and cancellation')
}
app
  .whenReady()
  .then(async () => {
    setTimeout(() => app.exit(1), 20000).unref()
    await check()
    app.quit()
  })
  .catch((error) => {
    console.error(error)
    app.exit(1)
  })
