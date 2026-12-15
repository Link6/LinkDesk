// Run the production main process, both preloads and the compiled native SPA.
// This exercises session ownership without any host keyboard or display assumptions.
const { app } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { startFixture } = require('../fixtures/vnc-fixture.cjs')
const { productName } = require('../../package.json')

const cache = path.resolve(__dirname, '../../.cache')
fs.mkdirSync(cache, { recursive:true })
const data = fs.mkdtempSync(path.join(cache, 'sessions-'))
const profile = path.join(data, productName)
fs.mkdirSync(profile)
fs.writeFileSync(path.join(profile, 'devices.json'), JSON.stringify({
  preferences: { autoPing:false, autoUpdate:false }
}))
app.setPath('appData', data)
app.setPath('userData', profile)
app.disableHardwareAcceleration()
const windows = []
app.on('browser-window-created', (_, win) => windows.push(win))
require('../../electron/main/connection/discovery.cjs').discover = publish => {
  const refresh = () => publish({ devices:[], problem:'' })
  refresh()
  return { refresh, close() {} }
}
require('../../electron/main/index.cjs')

async function until(check, label) {
  const end = Date.now() + 15000
  while (Date.now() < end) {
    if (await check()) return
    await wait(50)
  }
  throw Error('Timeout: ' + label)
}
const run = (win, code) => win.webContents.executeJavaScript(code)
const snapshot = () => run(windows[0], 'window.desktop.snapshot()')
async function check() {
  const fixtures = [await startFixture(), await startFixture()]
  try {
    await until(() => windows[0]?.isVisible(), 'home')
    for (const [index, fixture] of fixtures.entries()) {
      const request = { mode:'vnc', id:'fixture-' + index, name:'Loopback ' + index,
        host:'127.0.0.1', port:fixture.port, password:'', options:{ clipboard:'off', autoStart:true } }
      const result = await run(windows[0], 'window.desktop.connect(' + JSON.stringify(request) + ')')
      assert.ok(!result.error, result.error)
      await until(async () => (await snapshot()).sessions.filter(s => s.status === 'connected').length === index + 1, 'active ' + index)
    }
    const [home, first, second] = windows
    assert.notEqual(first.webContents.session, second.webContents.session)
    assert.notEqual(first.webContents.getURL(), second.webContents.getURL())
    await until(async () => (await snapshot()).recent.every(item => item.lastConnected), 'recording')
    // The page may lose its input surface. This must not flip a connected session to waiting.
    const report = run(first, `new Promise(resolve => {
      document.querySelector('[data-linkdesk=input]').remove()
      document.addEventListener('linkdesk:state', () => resolve(true), { once:true })
    })`)
    await Promise.race([report, wait(5000, null, {ref:false}).then(() => { throw Error('No viewer state after surface removal') })])
    assert.equal((await snapshot()).sessions.find(s => s.id === 'fixture-0').status, 'connected')
    home.close()
    assert.ok(!home.isVisible())
    first.close()
    await until(async () => (await snapshot()).sessions.length === 1, 'first closed')
    assert.equal((await snapshot()).sessions[0].id, 'fixture-1')
    assert.equal((await snapshot()).sessions[0].status, 'connected')
    second.close()
    await until(async () => home.isVisible() && !(await snapshot()).sessions.length, 'last closed')
    console.log('PASS two embedded VNC sessions, independent windows, surface loss and shutdown')
  } finally {
    await Promise.all(fixtures.map(f => f.close()))
  }
}
check().catch(error => {
  console.error(error)
  app.once('will-quit', () => app.exit(1))
}).finally(() => app.quit())
