// Run the production main process, both preloads and the compiled native SPA.
// This exercises session ownership without any host keyboard or display assumptions.
const { app, dialog, ipcMain } = require('electron')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { startFixture } = require('../fixtures/vnc-fixture.cjs')
const { startGatewayLink } = require('../fixtures/gateway-link.cjs')
const { productName, version } = require('../../package.json')
const { events } = require('../../../contracts/viewer.ts')

const base = path.resolve(__dirname, '../..')
const packaged = process.argv.includes('--package')
const stability = process.argv.includes('--stability')
// Extract away from the checkout so missing dependencies cannot resolve via
// a development node_modules directory higher up the tree.
const cache = packaged ? require('node:os').tmpdir() : path.join(base, '.cache')
fs.mkdirSync(cache, { recursive:true })
const data = fs.mkdtempSync(path.join(cache, 'sessions-'))
function packagedRoot() {
  const dist = path.join(base, 'dist', process.argv.includes('--local') ? 'local' : '')
  const name = 'LinkDesk-v' + version
  let resources = path.join(dist, name, 'resources')
  if (process.platform === 'darwin') {
    const archive = path.join(dist, name + '-macOS-arm64-preview.zip')
    const folder = 'LinkDesk.app/Contents/Resources'
    require('node:child_process').execFileSync('tar', ['-xf', archive, '-C', data, folder + '/app/', folder + '/native/'])
    app.once('quit', () => fs.rmSync(path.join(data, 'LinkDesk.app'), { recursive:true, force:true }))
    resources = path.join(data, folder)
  }
  Object.defineProperty(process, 'resourcesPath', { value:resources })
  Object.defineProperty(app, 'isPackaged', { value:true })
  return path.join(resources, 'app')
}
const root = packaged ? packagedRoot() : base
const profile = path.join(data, productName)
fs.mkdirSync(profile)
fs.writeFileSync(path.join(profile, 'devices.json'), JSON.stringify({
  preferences: { autoPing:false, autoUpdate:false }
}))
app.setPath('appData', data)
app.setPath('userData', profile)
app.disableHardwareAcceleration()
const windows = []
app.on('browser-window-created', (_, win) => {
  windows.push(win)
  if (!stability) return
  // Long tests must never forward the operator's keystrokes to a fixture.
  win.webContents.on('before-input-event', event => event.preventDefault())
  win.webContents.setBackgroundThrottling(false)
})
require(path.join(root, 'electron/main/connection/discovery.cjs')).discover = publish => {
  const refresh = () => publish({ devices:[], problem:'' })
  refresh()
  return { refresh, close() {} }
}
// Keep the real native gateway. End it independently of the window below.
const gateway = require(path.join(root, 'electron/main/connection/gateway.cjs'))
const { startGateway } = gateway
const gatewayClosures = []
let latestGateway, gatewayLink, draftOwner, reviews = 0
gateway.startGateway = async (...args) => {
  latestGateway = await startGateway(...args)
  if (stability) gatewayClosures.push(latestGateway.closed)
  if (stability && gatewayClosures.length === 1) {
    try { gatewayLink = await startGatewayLink(latestGateway.origin) }
    catch (err) { await latestGateway.stop(); throw err }
    return { ...latestGateway, origin:gatewayLink.origin }
  }
  return latestGateway
}
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (name, handler) => {
  if (name === 'forget') return handle(name, (event, id) => {
    // The deletion has entered the vault and has yet to enqueue the profile write.
    const result = handler(event, id)
    app.quit()
    app.quit()
    return result
  })
  if (name !== 'viewer-draft') return handle(name, handler)
  return handle(name, async (event, present) => {
    const result = await handler(event, present)
    if (!result.error) draftOwner = present ? event.sender : null
    return result
  })
}
dialog.showMessageBox = async (owner, options) => {
  assert.equal(owner.webContents, draftOwner)
  assert.deepEqual(options.buttons, ['继续操作', '仍然关闭'])
  assert.match(options.detail, /草稿/)
  reviews++
  return { response:0 }
}
let quitReviews = 0
dialog.showMessageBoxSync = options => {
  assert.deepEqual(options.buttons, ['继续操作', '仍然退出'])
  assert.match(options.detail, /草稿/)
  quitReviews++
  return 0
}
require(path.join(root, 'electron/main/index.cjs'))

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
async function closeWindow(win) {
  const closed = once(win, 'closed', { signal:AbortSignal.timeout(15000) })
  win.close()
  await closed
}
async function openDisplay(primary) {
  // The one-framebuffer fixture exercises window ownership, not display pixels.
  const index = windows.length
  await run(primary, `document.dispatchEvent(new CustomEvent('${events.display}', {detail:'2'}))`)
  await until(() => windows[index]?.isVisible(), 'secondary viewer')
  const display = windows[index]
  assert.equal(display.webContents.session, primary.webContents.session)
  assert.equal(new URL(display.webContents.getURL()).pathname, '/display/2')
  await until(() => run(display, "!!document.getElementById('desktop-tools')?.shadowRoot?.getElementById('input-draft')"), 'display ready')
  return display
}
async function retainDraft(win, interrupt = () => latestGateway.stop()) {
  const viewer = code => run(win, `(() => {
    const ui = id => document.getElementById('desktop-tools').shadowRoot.getElementById(id)
    const draft = ui('input-draft')
    ${code}
  })()`)
  const setDraft = text => viewer(`draft.value = ${JSON.stringify(text)}; draft.dispatchEvent(new Event('input'))`)
  const text = '未发送的草稿\nkeep local'
  const expected = reviews + 1
  await setDraft(text)
  await until(() => draftOwner === win.webContents, 'draft tracked')
  await interrupt()
  await until(() => {
    assert.ok(!win.isDestroyed(), 'the healthy draft window was destroyed')
    return reviews === expected
  }, 'draft review')
  await until(() => viewer("return !ui('input-panel').hidden && !ui('input-page-text').hidden"), 'draft visible')
  assert.equal(await viewer('return draft.value'), text)
  assert.ok(await viewer("return ui('input-submit').disabled"))
  return async () => {
    assert.equal(await viewer('return draft.value'), text)
    await setDraft('')
    await until(() => !draftOwner, 'old draft cleared')
    await closeWindow(win)
    assert.equal(reviews, expected)
  }
}
async function checkClipboardMode(win, id) {
  // Observe only mode names. The fixture never reads the system clipboard.
  await run(win, `(() => {
    const root = document.getElementById('desktop-tools').shadowRoot
    const select = root.getElementById('clipboard')
    const modes = []
    const events = new AbortController()
    let applied
    document.addEventListener('${events.command}', event => {
      const command = JSON.parse(event.detail)
      if (command.action === 'clipboard') modes.push(command.mode)
    }, { signal: events.signal })
    document.addEventListener('${events.state}', event => {
      applied = JSON.parse(event.detail).clipboard
    }, { signal: events.signal })
    window.modeCheck = {
      select(mode) {
        select.value = mode
        select.dispatchEvent(new Event('change', { bubbles: true }))
      },
      matches: mode => applied === mode && select.value === mode &&
        root.getElementById('send-local').disabled === (mode === 'off'),
      modes, stop: () => events.abort()
    }
  })()`)
  const modes = ['manual', 'off']
  for (const mode of modes) {
    await run(win, `modeCheck.select('${mode}')`)
    await until(() => run(win, `modeCheck.matches('${mode}')`), 'clipboard mode ' + mode)
    const record = (await snapshot()).recent.find(item => item.id === id)
    assert.equal(record.options.clipboard, mode)
  }
  assert.deepEqual(await run(win, 'modeCheck.modes'), modes)
  await run(win, 'modeCheck.stop(); delete window.modeCheck')
}

async function check() {
  const verifyStability = stability && require('./session-stability.cjs')
  const fixtures = [await startFixture(), await startFixture()]
  const manualId = '127.0.0.1:' + fixtures[1].port
  const discoveredId = 'loopback._rfb._tcp.local'
  async function connect(index, { name = 'Loopback ' + index, id = index === 0 ? 'fixture-0' : undefined } = {}) {
    const request = { mode:'vnc', id, name, host:'127.0.0.1',
      port:fixtures[index].port, password:'', options:{ clipboard:'off', autoStart:true } }
    const result = await run(windows[0], 'window.desktop.connect(' + JSON.stringify(request) + ')')
    assert.ok(!result.error, result.error)
  }
  try {
    await until(() => windows[0]?.isVisible(), 'home')
    for (const index of fixtures.keys()) {
      await connect(index)
      await until(async () => (await snapshot()).sessions.filter(s => s.status === 'connected').length === index + 1, 'active ' + index)
    }
    const [home, first, second] = windows
    const firstPartition = first.webContents.session
    assert.notEqual(firstPartition, second.webContents.session)
    assert.notEqual(first.webContents.getURL(), second.webContents.getURL())
    await until(async () => (await snapshot()).recent.filter(item => item.lastConnected).length === 2, 'recording')
    if (verifyStability) {
      return await verifyStability({
        fixtures, windows, manualId, gatewayLink, gatewayClosures, run, snapshot, until, closeWindow, watchdog
      })
    }
    // Restoring a hidden window verifies the focus path without relying on OS focus policies.
    first.hide()
    await connect(0)
    await until(() => first.isVisible(), 'existing viewer restored')
    // The second connection was entered manually. Discovery supplies a different ID.
    second.hide()
    await connect(1, { id:discoveredId })
    await until(() => second.isVisible(), 'manual viewer restored from discovery')
    assert.equal(windows.length, 3)
    assert.equal((await snapshot()).recent.length, 2)
    assert.deepEqual(fixtures.map(f => f.accepts), [1, 1])
    await checkClipboardMode(first, 'fixture-0')
    // The page may lose its input surface. This must not flip a connected session to waiting.
    const report = run(first, `new Promise(resolve => {
      document.querySelector('[data-linkdesk=input]').remove()
      document.addEventListener('linkdesk:state', () => resolve(true), { once:true })
    })`)
    await Promise.race([report, wait(5000, null, {ref:false}).then(() => { throw Error('No viewer state after surface removal') })])
    assert.equal((await snapshot()).sessions.find(s => s.id === 'fixture-0').status, 'connected')
    home.close()
    assert.ok(!home.isVisible())
    await closeWindow(first)
    const remaining = (await snapshot()).sessions
    assert.deepEqual(remaining.map(s => [s.id, s.status]), [[manualId, 'connected']])
    // Reopen as soon as the window closes, without waiting for the old gateway to drain.
    await connect(0, { name:'Reopened' })
    await until(async () => (await snapshot()).sessions.filter(s => s.status === 'connected').length === 2, 'reopened')
    assert.equal(windows.length, 4)
    const reopened = windows[3]
    assert.notEqual(reopened.webContents.session, firstPartition)
    assert.notEqual(reopened.webContents.session, second.webContents.session)
    assert.deepEqual(fixtures.map(f => f.accepts), [2, 1])
    const { recent } = JSON.parse(fs.readFileSync(path.join(profile, 'devices.json'), 'utf8'))
    assert.deepEqual(recent.map(r => [r.id, r.name]), [['fixture-0', 'Reopened'], [manualId, 'Loopback 1']])

    // Decline closing an unsent draft. This window must no longer own the device.
    const closeOld = await retainDraft(reopened)
    assert.deepEqual((await snapshot()).sessions.map(s => s.id), [manualId])
    await connect(0)
    await until(async () => (await snapshot()).sessions.filter(s => s.status === 'connected').length === 2, 'new owner')
    assert.equal(windows.length, 5)
    assert.deepEqual(fixtures.map(f => f.accepts), [3, 1])
    await closeOld()
    assert.deepEqual((await snapshot()).sessions.map(s => [s.id, s.status]).sort(),
      [[manualId, 'connected'], ['fixture-0', 'connected']])
    const display = await openDisplay(second)
    await closeWindow(display)
    assert.equal((await snapshot()).sessions.find(s => s.id === manualId).status, 'connected')
    assert.equal(fixtures[1].accepts, 1)
    const closeLastDraft = await retainDraft(windows[4])
    await until(async () => (await snapshot()).sessions.length === 1, 'replacement closed')
    assert.equal((await snapshot()).sessions[0].id, manualId)
    await closeWindow(second)
    await until(async () => home.isVisible() && !(await snapshot()).sessions.length, 'last closed')
    const unexpectedQuit = event => {
      event.preventDefault()
      fail(Error('Quit discarded the retained draft'))
    }
    app.once('will-quit', unexpectedQuit)
    app.quit()
    await until(() => quitReviews === 1, 'cancel quit with a retained draft')
    home.close()
    assert.ok(!home.isDestroyed() && !home.isVisible())
    await closeLastDraft()
    await until(() => home.isVisible(), 'home after the last draft closes')
    app.removeListener('will-quit', unexpectedQuit)

    // A crashed primary cannot review the draft on a still-responsive display.
    await connect(1, { id:discoveredId })
    await until(async () => (await snapshot()).sessions[0]?.status === 'connected', 'reopened via discovery')
    assert.equal((await snapshot()).sessions[0].id, manualId)
    const primary = windows.at(-1)
    const other = await openDisplay(primary)
    assert.notEqual(primary.webContents.getOSProcessId(), other.webContents.getOSProcessId())
    const closeDisplayDraft = await retainDraft(other, () => primary.webContents.forcefullyCrashRenderer())
    await until(async () => primary.isDestroyed() && !(await snapshot()).sessions.length, 'crashed session retired')
    home.close()
    assert.ok(!home.isDestroyed() && !home.isVisible())
    await closeDisplayDraft()
    await until(() => home.isVisible(), 'home after orphaned display closes')
    return manualId
  } finally {
    await Promise.all([gatewayLink?.close(), ...fixtures.map(f => f.close())])
  }
}
function fail(error) {
  console.error(error)
  // Skip the native quit confirmation if a draft assertion failed.
  app.exit(1)
}
// A stalled renderer can also leave executeJavaScript pending inside until().
const watchdog = stability && setTimeout(() => fail(Error('Timeout: no stability progress')), 60000)
function earlyQuit(event) {
  event.preventDefault()
  fail(Error('Application quit before stability checks completed'))
}
if (stability) app.once('before-quit', earlyQuit)
check().then(result => {
  if (stability) {
    app.removeListener('before-quit', earlyQuit)
    app.once('will-quit', () => {
      clearTimeout(watchdog)
      console.log(packaged ? 'Packaged' : 'Development', 'PASS', result)
    })
    app.quit()
    return
  }
  const remainingId = result
  // The forget handler above requests quit twice while the command is in flight.
  const timer = setTimeout(() => fail(Error('Timeout: quit while forgetting')), 15000)
  app.once('will-quit', event => {
    clearTimeout(timer)
    try {
      const { recent } = JSON.parse(fs.readFileSync(path.join(profile, 'devices.json'), 'utf8'))
      assert.deepEqual(recent.map(r => r.id), [remainingId])
      const log = fs.readFileSync(path.join(profile, 'logs', 'events.jsonl'), 'utf8')
      const events = log.trim().split('\n').map(line => JSON.parse(line))
      assert.ok(events.some(e => e.source === 'window' && e.code === 'WINDOW_EXITED'))
      for (const event of events) {
        assert.deepEqual(Object.keys(event).sort(), ['at', 'code', 'source'])
      }
      console.log(packaged ? 'Packaged' : 'Development', 'PASS embedded VNC sessions, clipboard modes, discovery reuse, surface loss, reopen, gateway and renderer failures, drafts, diagnostics and durable shutdown')
    } catch (error) {
      event.preventDefault()
      fail(error)
    }
  })
  return run(windows[0], 'void window.desktop.forget("fixture-0")')
}).catch(fail)
