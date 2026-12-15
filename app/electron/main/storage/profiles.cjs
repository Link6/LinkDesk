const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { endpoint } = require('../connection/gateway.cjs')

const defaults = { smartKeys: true, autoStart: true, fullscreen: false, autoUpdate: true, autoPing: true }

function preferences(values, base = defaults) {
  const result = {}
  for (const key of Object.keys(defaults)) {
    result[key] = [values?.[key], base?.[key], defaults[key]].find(item => typeof item === 'boolean')
  }
  return result
}

// Keep the user's explicit overrides separate from defaults. A device using
// the default scene should still pick up later global preference changes.
const scenes = {
  default: {},
  office: { keyMode: 'office', quality: 'sharp', clipboard: 'auto' },
  coding: { keyMode: 'developer', quality: 'sharp', clipboard: 'manual' },
  video: { quality: 'smooth', audio: true, fullscreen: true },
  travel: { quality: 'save', audio: false, clipboard: 'manual' },
  watch: { quality: 'save', audio: false, clipboard: 'off', mini: true, fullscreen: false }
}
const choices = {
  scene: Object.keys(scenes),
  keyMode: ['office', 'native', 'developer', 'custom'],
  glass: ['clear', 'frosted', 'contrast'],
  zoom: ['fit', '100', '125', '150', '200'],
  quality: ['auto', 'sharp', 'smooth', 'save'],
  clipboard: ['auto', 'manual', 'off']
}

function overrides(input) {
  const selected = {}
  for (const [key, allowed] of Object.entries(choices)) {
    if (allowed.includes(input?.[key])) selected[key] = input[key]
  }
  for (const key of ['smartKeys', 'autoStart', 'fullscreen', 'audio', 'mini']) {
    if (typeof input?.[key] === 'boolean') selected[key] = input[key]
  }
  return selected
}

function deviceOptions(options, prefs) {
  const global = preferences(prefs)
  const selected = overrides(options)
  const scene = selected.scene || 'default'
  const result = {
    scene, autoStart: global.autoStart, fullscreen: global.fullscreen,
    keyMode: global.smartKeys ? 'office' : 'native', zoom: 'fit', audio: true,
    glass: 'clear', quality: 'auto', mini: false, clipboard: 'auto', ...scenes[scene], ...selected
  }
  if (!selected.keyMode && selected.smartKeys !== undefined) {
    result.keyMode = selected.smartKeys ? 'office' : 'native'
  }
  result.smartKeys = result.keyMode !== 'native'
  if (result.mini) result.fullscreen = false
  return result
}

function presets(prefs) {
  return Object.fromEntries(Object.keys(scenes).map(scene => [scene, deviceOptions({ scene }, prefs)]))
}

// Never serialize a file list, login secret or the temporary session cache.
function transferSettings(value) {
  if (!value || !['sftp','shared'].includes(value.method)) return
  const result = { method:value.method }
  if (typeof value.folder === 'string' && path.isAbsolute(value.folder) &&
      value.folder.length <= 4096 && !value.folder.includes('\0')) result.folder = value.folder
  if (Number.isInteger(value.port) && value.port >= 1 && value.port <= 65535 &&
      typeof value.username === 'string' && value.username.trim() && value.username.length <= 255 &&
      ['Downloads','Desktop','.'].includes(value.directory) &&
      typeof value.fingerprint === 'string' && /^SHA256:[a-zA-Z0-9+/]{43}$/.test(value.fingerprint)) {
    result.port = value.port
    result.username = value.username
    result.directory = value.directory
    result.fingerprint = value.fingerprint
  }
  if (value.method === 'shared' ? result.folder : result.fingerprint) return result
}

// Keep a separate, explicit set of fields for disk and the home renderer.
function profile(input) {
  const { name, host, port, username, mode } = endpoint(input)
  const id = typeof input.id === 'string' && input.id ? input.id.slice(0, 320) : host + ':' + port
  const lastUsed = Number.isSafeInteger(input.lastUsed) ? input.lastUsed : 0
  const result = { id, name, host, port, username, mode,
    favorite: input.favorite === true, lastUsed }
  const transfer = transferSettings(input.transfer)
  if (transfer) result.transfer = transfer
  if (Number.isSafeInteger(input.lastSaved) && input.lastSaved > 0) result.lastSaved = input.lastSaved
  if (input.manualAddress === true) result.manualAddress = true
  if (Number.isSafeInteger(input.lastConnected) && input.lastConnected > 0) result.lastConnected = input.lastConnected
  const options = overrides(input.options)
  if (Object.keys(options).length) result.options = options
  if (input.input && typeof input.input === 'object') {
    const { normalizeInput } = require('../../../shared/input/input-tools.js')
    result.input = normalizeInput(input.input, mode.startsWith('ard'))
  }
  if (typeof input.backupHost === 'string' && input.backupHost.trim()) {
    const backup = endpoint({ mode: 'vnc', host: input.backupHost, port: input.backupPort ?? port })
    result.backupHost = backup.host
    result.backupPort = backup.port
    result.autoBackup = input.autoBackup === true
  }
  if (typeof input.wakeMac === 'string' && input.wakeMac.trim()) {
    const mac = input.wakeMac.trim().replace(/[:-]/g, '').toUpperCase()
    if (!/^(?!0{12}$|F{12}$)[A-F0-9]{12}$/.test(mac)) throw Error('请检查设备的网卡 MAC 地址。')
    result.wakeMac = mac.match(/../g).join(':')
  }
  return result
}

function readSettings(data) {
  const recent = []
  for (const entry of Array.isArray(data?.recent) ? data.recent : []) {
    try { recent.push(profile(entry)) } catch { /* Ignore one incomplete record. */ }
  }
  return {
    binary: typeof data?.binary === 'string' ? data.binary : '',
    preferences: preferences(data?.preferences), recent
  }
}

function sameAddress(a, b) {
  return a.host.toLowerCase() === b.host.toLowerCase() && a.port === b.port
}

// Use sanitized profiles only. A manual address and a discovery service name
// can identify the same login, but one host can serve several accounts/modes.
function targetKey({ host, port, mode, username }) {
  return JSON.stringify([host.toLowerCase(), port, mode, username || ''])
}

// Old manual IDs are "host:port". An edited device keeps its ID, so a new
// device at the old address must never take over that ID or its credentials.
function resolveDevice(recent, input, saving = false) {
  const next = profile(input)
  const known = recent.some(item => item.id === next.id)
  // Keep explicitly selected existing rows independent, including legacy
  // duplicates which may have different settings and saved passwords.
  if (input.id && (known || saving)) return next
  if (saving) {
    if (recent.some(item => sameAddress(item, next))) throw Error('该地址和端口已保存，请在「最近使用」中编辑已有设备。')
  } else {
    const key = targetKey(next)
    const existing = recent.find(item => targetKey(item) === key)
    if (existing) return { ...next, id:existing.id }
  }
  if (known) next.id = randomUUID()
  return next
}

function updateDevice(recent, input, now, saving) {
  const next = profile(input)
  const previous = recent.find(item => item.id === next.id)
  const moved = previous && !sameAddress(previous, next)
  const sameTarget = previous && targetKey(previous) === targetKey(next)
  // Existing rows for separate logins can still be renamed. A new or
  // changed identity must pass the usual duplicate-address check.
  if (saving && !sameTarget && recent.some(item => item.id !== next.id && sameAddress(item, next))) {
    throw Error('该地址和端口已属于另一台设备，请检查主机名和端口。')
  }
  delete next.transfer
  if (sameTarget && previous.transfer) next.transfer = previous.transfer
  // Usage and favorites come from the saved row, never from the editor.
  next.favorite = previous?.favorite ?? false
  next.lastUsed = saving ? (sameTarget ? previous.lastUsed : 0) : now
  delete next.lastConnected
  if (sameTarget && previous.lastConnected) next.lastConnected = previous.lastConnected
  if (saving) next.lastSaved = now
  else if (previous?.lastSaved) next.lastSaved = previous.lastSaved
  if (previous?.manualAddress || (saving && moved)) next.manualAddress = true
  if (!next.input && previous?.input && previous.mode.startsWith('ard') === next.mode.startsWith('ard')) {
    next.input = previous.input
  }
  if (input.options === undefined && previous?.options) next.options = previous.options
  return [next, ...recent.filter(item => item.id !== next.id)]
}

function saveProfile(recent, input, now = Date.now()) {
  return updateDevice(recent, input, now, true)
}

// A live device must keep its profile even when older than the ordinary history limit.
function trimHistory(recent, active) {
  let unpinned = 0
  return recent.filter(item => item.favorite || item.lastSaved || ++unpinned <= 20 || active?.has(item.id))
}

function remember(recent, input, now = Date.now(), active) {
  return trimHistory(updateDevice(recent, input, now, false), active)
}

function markConnected(recent, id, when = Date.now()) {
  return recent.map(device => device.id === id ? { ...device, lastConnected: when } : device)
}

function editHistory(recent, id, action) {
  if (!recent.some(item => item.id === id)) throw Error('找不到这条连接记录。')
  if (action === 'forget') return recent.filter(item => item.id !== id)
  if (action !== 'favorite') throw Error('未知操作。')
  return recent.map(item => item.id === id ? { ...item, favorite: !item.favorite } : item)
}

async function loadSettings(file, legacyFile) {
  // A syntax error here belongs to the current profile's backup path in main.
  try {
    return { state: readSettings(JSON.parse(await fs.readFile(file, 'utf8'))) }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (!legacyFile) return { state: readSettings() }

  let state
  try {
    const old = JSON.parse(await fs.readFile(legacyFile, 'utf8'))
    if (!old || typeof old !== 'object' || Array.isArray(old)) throw Error('Invalid profile')
    state = readSettings(old)
  } catch (error) {
    return {
      state: readSettings(),
      migrationWarning: error.code === 'ENOENT' ? '' : '无法读取旧版设置，已保留原文件并使用默认设置。'
    }
  }

  // Publish the sanitized data atomically without replacing a profile that
  // appeared during import. The original file is never written or renamed.
  const staged = file + '.' + randomUUID() + '.tmp'
  try {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(staged, JSON.stringify(state), { flag: 'wx', mode: 0o600 })
    await fs.link(staged, file)
    return { state }
  } catch (error) {
    if (error.code === 'EEXIST') return loadSettings(file)
    return { state, migrationWarning: '旧版设置已载入，但暂时无法保存到新目录。' }
  } finally {
    await fs.unlink(staged).catch(() => {})
  }
}

// Serialize read-modify-write operations from both windows. A failed write
// must not change the in-memory snapshot or block the next edit.
async function openStore(file, legacyFile) {
  let { state, migrationWarning = '' } = await loadSettings(file, legacyFile)
  let queue = Promise.resolve()
  return {
    migrationWarning,
    get value() { return state },
    change(patch) {
      const operation = queue.then(async () => {
        const next = { ...state, ...patch(state) }
        await fs.writeFile(file + '.tmp', JSON.stringify(next), { mode: 0o600 })
        await fs.rename(file + '.tmp', file)
        state = next
      })
      queue = operation.catch(() => {})
      return operation
    },
    flush: () => queue
  }
}

module.exports = { openStore, readSettings, trimHistory, remember, saveProfile, resolveDevice, targetKey, editHistory, preferences, profile, deviceOptions, presets, markConnected, transferSettings }
