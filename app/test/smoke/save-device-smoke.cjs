// Windows Electron integration test. Exercise the actual home preload, IPC
// handlers, profile store and safeStorage with no remote desktop or network.
const { app, safeStorage } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes, randomInt } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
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
const data = fs.mkdtempSync(path.join(cache, 'save-device-'))
const profile = path.join(data, productName)
const devices = path.join(profile, 'devices.json')
const vault = path.join(profile, 'vault')
fs.mkdirSync(profile)
fs.writeFileSync(devices, JSON.stringify({ preferences: { autoUpdate: false }, recent: [] }))
app.setPath('appData', data)
app.setPath('userData', profile)
app.disableHardwareAcceleration()

// Static diagnostics only. Do not print IPC input, files, or exception data.
let stage = 'startup'
function expect(ok, label) {
  if (!ok) { stage = label; throw Error(label) }
}
const samples = [randomBytes(16).toString('hex'), randomBytes(16).toString('hex')]
const containsSample = bytes => samples.some(value => bytes.includes(value) ||
  bytes.includes(Buffer.from(value, 'utf16le')) || bytes.includes(Buffer.from(value).toString('base64')))
const windows = []
app.on('browser-window-created', (_, win) => windows.push(win))
require(path.join(root, 'electron/main/connection/discovery.cjs')).discover = notify => {
  const refresh = () => notify({ devices: [], problem: '' })
  refresh()
  return { refresh, close() {} }
}
let networkCalls = 0
function offlineOnly() {
  networkCalls++
  throw Error('Saving a device must not initiate a connection')
}
const network = require(path.join(root, 'electron/main/connection/network.cjs'))
network.route = network.connectTime = network.wake = offlineOnly
require(path.join(root, 'electron/main/connection/gateway.cjs')).startGateway = offlineOnly

// Keep a copy of the ciphertext produced by the real platform service for
// the opted-in fixture so the on-disk bytes can be verified without decrypting.
let encrypted
const vaultModule = require(path.join(root, 'electron/main/storage/vault.cjs'))
const openVault = vaultModule.openVault
vaultModule.openVault = (directory, crypto) => openVault(directory, {
  isAsyncEncryptionAvailable: () => crypto.isAsyncEncryptionAvailable(),
  decryptStringAsync: bytes => crypto.decryptStringAsync(bytes),
  async encryptStringAsync(text) {
    const bytes = await crypto.encryptStringAsync(text)
    if (JSON.parse(text).password === samples[1] && !encrypted) encrypted = Buffer.from(bytes)
    return bytes
  }
})
require(path.join(root, 'electron/main/index.cjs'))

async function invoke(method, value) {
  const input = value === undefined ? '' : JSON.stringify(value)
  const reply = await windows[0].webContents.executeJavaScript('window.desktop.' + method + '(' + input + ')')
  const wire = Buffer.from(JSON.stringify(reply) || '')
  expect(!containsSample(wire) && !/"(password|ciphertext|encryptedPassword)"\s*:/i.test(wire.toString()),
    'response contains only permitted metadata')
  expect(networkCalls === 0 && windows.length === 1, 'no network, gateway, or viewer during save')
  return reply
}

async function save(input, rejected = false) {
  const result = await invoke('saveDevice', input)
  if (rejected) expect(!!result.error && !result.id, 'invalid save rejected')
  else expect(!result.error && typeof result.id === 'string' && result.id.length > 0 &&
    (!input.id || result.id === input.id), 'new or unchanged device ID')
  return result.id
}

async function verify(count, protectedId) {
  const state = await invoke('snapshot')
  const raw = fs.readFileSync(devices)
  const records = JSON.parse(raw).recent
  expect(!state.active && !state.sessions.length && !networkCalls, 'no connection was created')
  expect(state.recent.length === count && records.length === count, 'device count in snapshot and profile')
  for (const row of state.recent) {
    const disk = records.find(item => item.id === row.id)
    expect(disk && disk.name === row.name && disk.host === row.host && disk.port === row.port &&
      disk.favorite === row.favorite, 'persisted device matches snapshot')
    expect([row, disk].every(item => item.lastSaved > 0 && item.lastUsed === 0 && !Object.hasOwn(item, 'lastConnected')),
      'saving does not create usage history')
    expect(!!row.passwordSaved === (row.id === protectedId), 'correct password indicator')
  }
  expect(!containsSample(raw) && !/password|ciphertext/i.test(raw.toString()), 'profile contains no credentials')
  const files = fs.existsSync(vault) ? fs.readdirSync(vault, { withFileTypes: true }) : []
  expect(files.length === (protectedId ? 1 : 0), 'expected encrypted record count')
  if (protectedId) {
    expect(files[0].isFile() && files[0].name.endsWith('.bin'), 'regular vault record')
    const bytes = fs.readFileSync(path.join(vault, files[0].name))
    expect(encrypted?.length && encrypted.equals(bytes) && !containsSample(bytes), 'unchanged safeStorage ciphertext')
    for (const token of [bytes.toString('base64'), bytes.toString('hex'), JSON.stringify([...bytes])]) {
      expect(!raw.includes(token) && !JSON.stringify(state).includes(token), 'vault bytes stay out of metadata')
    }
  }
  return state.recent
}

async function check() {
  for (let i = 0; i < 180 && !windows[0]?.isVisible(); i++) await delay(80)
  expect(windows[0]?.isVisible(), 'home window')
  const initial = await invoke('snapshot')
  expect(initial.passwordStorage && await safeStorage.isAsyncEncryptionAvailable(), 'Windows encryption available')
  await verify(0)

  const port = randomInt(20000, 60000)
  const mac = { mode: 'ard', name: '工作室', host: '127.0.0.1', port }
  stage = 'username validation'
  await save(mac, true)
  await verify(0)
  stage = 'create without password'
  mac.username = 'fixture-' + randomBytes(4).toString('hex')
  mac.id = await save(mac)
  const [created] = await verify(1)
  expect(created.id === mac.id && created.username === mac.username, 'saved account')
  if (!created.favorite) await invoke('favorite', mac.id)

  stage = 'edit without saving typed password'
  mac.name = '工作室 Mac'
  await save({ ...mac, password: samples[0], savePassword: false })
  const [edited] = await verify(1)
  expect(edited.id === mac.id && edited.favorite && edited.name === mac.name, 'edit preserves ID and favorite')

  stage = 'explicit password save without connecting'
  const other = { name: '备用', mode: 'vnc', host: mac.host, port: port + 1 }
  other.id = await save({ ...other, savePassword: true, password: samples[1] })
  expect(other.id !== mac.id, 'independent devices')
  await verify(2, other.id)
  stage = 'rename preserves saved password'
  other.name = '备用工作站'
  await save(other)
  const rows = await verify(2, other.id)
  expect(rows.find(item => item.id === other.id)?.name === other.name, 'renamed device')

  stage = 'duplicate endpoint refused'
  await save({ ...other, id: undefined, name: '重复地址' }, true)
  await save({ ...mac, port: other.port }, true)
  const intact = await verify(2, other.id)
  expect(intact.find(item => item.id === mac.id)?.port === port, 'failed edit leaves both devices intact')

  stage = 'address change requires explicit password reset'
  const moved = { ...other, host: '127.0.0.2' }
  await save(moved, true)
  const unchanged = await verify(2, other.id)
  expect(unchanged.find(item => item.id === other.id)?.host === other.host, 'unconfirmed move rejected')
  await save({ ...moved, confirmPasswordReset: true })
  const final = await verify(2)
  expect(final.find(item => item.id === other.id)?.host === moved.host, 'confirmed address change')
  expect(final.find(item => item.id === mac.id)?.favorite, 'other device unaffected')
  stage = 'reusing the former address creates an independent device'
  const newId = await save({ ...other, id: undefined, name: '原地址的新设备' })
  const all = await verify(3)
  expect(newId !== other.id && all.find(item => item.id === newId)?.host === other.host &&
    all.find(item => item.id === other.id)?.host === moved.host, 'old address cannot take over a moved device')
  console.log('PASS', packaged ? 'packaged' : 'development', 'offline save, edit, duplicate, encryption and confirmed reset')
}

check().catch(() => {
  console.error('FAIL save-device smoke at', stage)
  app.once('will-quit', () => app.exit(1))
}).finally(() => app.quit())
