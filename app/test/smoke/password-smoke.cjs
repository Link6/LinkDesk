// Run with Electron on Windows. --package loads the packaged app, client
// and gateway. All data and both RFB servers belong to this test run.
const { app, ipcMain, safeStorage } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { startFixture } = require('../fixtures/vnc-fixture.cjs')
const { productName, version } = require('../../package.json')

const base = path.resolve(__dirname, '../..')
const packaged = process.argv.includes('--package')
const resources = path.join(base, 'dist', 'LinkDesk-v' + version, 'resources')
const root = packaged ? path.join(resources, 'app') : base
if (packaged) {
  Object.defineProperty(process, 'resourcesPath', { value: resources })
  Object.defineProperty(app, 'isPackaged', { value: true })
}
const cache = path.join(base, '.cache')
fs.mkdirSync(cache, { recursive: true })
const data = fs.mkdtempSync(path.join(cache, 'password-smoke-'))
const profile = path.join(data, productName)
const devices = path.join(profile, 'devices.json')
const vault = path.join(profile, 'vault')
fs.mkdirSync(profile)
fs.writeFileSync(devices, JSON.stringify({ preferences: { autoUpdate: false }, recent: [] }))
app.setPath('appData', data)
app.setPath('userData', profile)
app.disableHardwareAcceleration()

// Keep diagnostics to static labels. Never print connect inputs, snapshots,
// clipboard values, vault files, renderer text, or exception payloads.
const samples = [randomBytes(16).toString('hex'), randomBytes(16).toString('hex')]
const outbound = []
let stage = 'startup'
function expect(ok, label) {
  if (!ok) { stage = label; throw Error(label) }
}
async function until(check, label) {
  for (let i = 0; i < 180; i++) {
    if (await check()) return
    await delay(80)
  }
  expect(false, label)
}
function hasSample(bytes) {
  return samples.some(value => bytes.includes(value) || bytes.includes(Buffer.from(value, 'utf16le')) ||
    bytes.includes(Buffer.from(value).toString('base64')))
}
function observe(payload) {
  const text = JSON.stringify(payload) || ''
  // Only availability and saved/not-saved indicators may leave the main process.
  if (hasSample(Buffer.from(text)) || /"(password|ciphertext|encryptedPassword|savePassword|useSavedPassword)"\s*:/i.test(text)) {
    outbound.push(null)
  } else outbound.push(text)
}
function checkStorage(count) {
  const entries = fs.existsSync(vault) ? fs.readdirSync(vault, { withFileTypes: true }) : []
  expect(entries.length === count, 'number of encrypted vault records')
  const raw = fs.readFileSync(devices)
  expect(!hasSample(raw) && !/password|ciphertext/i.test(raw.toString()), 'profile excludes passwords')
  expect(outbound.every(text => text !== null), 'renderer received only permitted metadata')
  for (const entry of entries) {
    expect(entry.isFile() && entry.name.endsWith('.bin'), 'only vault records in vault directory')
    const bytes = fs.readFileSync(path.join(vault, entry.name))
    expect(bytes.length > 0 && !hasSample(bytes), 'vault contains encrypted data only')
    expect(!raw.includes(bytes), 'raw vault bytes absent from profile')
    for (const token of [bytes.toString('base64'), bytes.toString('hex'), JSON.stringify([...bytes])]) {
      expect(!raw.includes(token) && outbound.every(text => !text.includes(token)), 'ciphertext stays in vault')
    }
  }
}

// Observe replies and notifications including viewer-init in the isolated
// preload, without retaining the original renderer-to-main requests.
const register = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (name, handler) => register(name, async (...args) => {
  const value = await handler(...args)
  observe(value)
  return value
})
const windows = []
app.on('browser-window-created', (_, win) => {
  windows.push(win)
  const web = win.webContents
  web.session.setPermissionRequestHandler((_, permission, allow) => allow(false))
  web.session.setPermissionCheckHandler(() => false)
  const send = web.send.bind(web)
  web.send = (channel, ...args) => {
    if (['devices', 'sessions', 'notice', 'preferences'].includes(channel)) observe(args)
    return send(channel, ...args)
  }
})
require(path.join(root, 'electron/main/connection/discovery.cjs')).discover = notify => {
  const refresh = () => notify({ devices: [], problem: '' })
  refresh()
  return { refresh, close() {} }
}

// The fixture offers RFB SecurityType None. Verify the synthetic input at
// the last main-process boundary, then give the real local gateway no password.
const gateway = require(path.join(root, 'electron/main/connection/gateway.cjs'))
const start = gateway.startGateway
let expected, attempts = 0, verified = 0
gateway.startGateway = async (native, target) => {
  attempts++
  expect(expected && target.mode === 'vnc' && target.host === '127.0.0.1' &&
    target.port === expected.port && target.password === expected.sample, 'gateway received the expected fixture input')
  verified++
  return start(native, { ...target, password: '' })
}
require(path.join(root, 'electron/main/index.cjs'))

const home = source => windows[0].webContents.executeJavaScript(source, true)
const snapshot = () => home('window.desktop.snapshot()')
const connect = input => home('window.desktop.connect(' + JSON.stringify(input) + ')')
const saved = (state, id) => state.recent.find(item => item.id === id)?.passwordSaved === true
async function open(record, sample, flags, manual = false) {
  const before = verified
  const index = windows.length
  expected = { port: record.port, sample }
  try {
    const reply = await connect({ ...record, ...flags, options: { autoStart: !manual, clipboard: 'off' } })
    expect(!reply.error && verified === before + 1, 'gateway started exactly once with matching test data')
  } finally { expected = undefined }
  const win = windows[index]
  expect(win && win.isVisible(), 'new viewer opened')
  if (manual) {
    await until(() => win.webContents.executeJavaScript(
      "document.documentElement.dataset.linkdeskReady === '1' && !!document.querySelector('.picker-target')"
    ), 'manual start picker')
  }
  return win
}
async function connected(id, shouldSave) {
  await until(async () => {
    const state = await snapshot()
    const session = state.sessions.find(item => item.id === id)
    return session?.status === 'connected' && state.recent[0]?.id === id &&
      !!state.recent[0].lastConnected && saved(state, id) === shouldSave
  }, 'successful session and save preference')
}
async function close(win) {
  win.close()
  await until(async () => win.isDestroyed() && !(await snapshot()).sessions.length, 'viewer closed')
}
async function rejectReuse(record) {
  const before = attempts
  const result = await connect({ ...record, password: '', useSavedPassword: true })
  expect(!!result.error && before === attempts, 'unmatched or forgotten entry rejected before gateway startup')
}

async function check() {
  const fixtures = []
  try {
    await until(() => windows[0]?.isVisible(), 'home window')
    const initial = await snapshot()
    expect(initial.passwordStorage === true && await safeStorage.isAsyncEncryptionAvailable(), 'Windows safeStorage available')
    expect(initial.recent.length === 0, 'isolated test profile')
    const first = await startFixture()
    fixtures.push(first)
    const second = await startFixture()
    fixtures.push(second)
    const a = { id: 'fixture', mode: 'vnc', host: '127.0.0.1', port: first.port }
    const b = { ...a, id: 'other', port: second.port }
    const optIn = { password: samples[0], savePassword: true }

    stage = 'first connection'
    const firstWin = await open(a, samples[0], optIn, true)
    const waiting = await snapshot()
    expect(waiting.recent[0]?.id === a.id && !waiting.recent[0].lastConnected &&
      !saved(waiting, a.id), 'no credential before login')
    checkStorage(0)
    await firstWin.webContents.executeJavaScript("document.dispatchEvent(new Event('linkdesk:retryTarget'))", true)
    await connected(a.id, true)
    checkStorage(1)
    await close(firstWin)

    stage = 'device identity and backup isolation'
    await rejectReuse({ ...a, id: b.id })
    await rejectReuse({ ...a, port: b.port })
    await rejectReuse({ ...a, backupHost: b.host, backupPort: b.port, useBackup: true })
    checkStorage(1)

    stage = 'stored reconnect'
    const restored = await open(a, samples[0], { password: '', useSavedPassword: true })
    await connected(a.id, true)
    await close(restored)
    checkStorage(1)

    stage = 'manual connection without saving'
    const unsaved = await open(b, samples[1], { password: samples[1], savePassword: false })
    await connected(b.id, false)
    await close(unsaved)
    checkStorage(1)
    await rejectReuse(b)

    stage = 'two independently stored devices'
    const other = await open(b, samples[1], { password: samples[1], savePassword: true })
    await connected(b.id, true)
    await close(other)
    checkStorage(2)
    const forget = await home("window.desktop.forgetPassword('fixture')")
    const afterForget = await snapshot()
    expect(!forget.error && !saved(afterForget, a.id) && saved(afterForget, b.id) &&
      afterForget.recent.length === 2, 'forget removes only the selected credential')
    await rejectReuse(a)
    checkStorage(1)

    stage = 'remaining entry reconnect and clear'
    const remaining = await open(b, samples[1], { password: '', useSavedPassword: true })
    await connected(b.id, true)
    await close(remaining)
    const clear = await home('window.desktop.clearPasswords()')
    const afterClear = await snapshot()
    expect(!clear.error && afterClear.recent.length === 2 && afterClear.recent.every(row => !row.passwordSaved),
      'clear preserves device history')
    await rejectReuse(b)
    checkStorage(0)
    stage = 'offline encrypted save and later connection'
    const before = attempts
    const offline = await home('window.desktop.saveDevice(' + JSON.stringify({ ...a, ...optIn }) + ')')
    expect(offline.passwordSaved && attempts === before, 'opt-in offline save without gateway')
    checkStorage(1)
    const later = await open(a, samples[0], { password: '', useSavedPassword: true })
    await connected(a.id, true)
    await close(later)
    await home('window.desktop.clearPasswords()')
    checkStorage(0)
    console.log('PASS', packaged ? 'packaged' : 'development', 'safeStorage, offline and connected opt-in, reconnect, isolation, forget and clear')
  } finally {
    await Promise.all(fixtures.map(fixture => fixture.close()))
  }
}

check().catch(() => {
  console.error('FAIL password smoke at', stage)
  app.once('will-quit', () => app.exit(1))
}).finally(() => app.quit())
