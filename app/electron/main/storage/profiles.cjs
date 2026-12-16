// @ts-check
/** @import { DeviceRequest, Endpoint } from '../../../../contracts/device.ts' */
/** @import { Profile, State, Store, TransferSettings } from '../application/storage.ts' */
/** @typedef {{ has(id: string): boolean }} ActiveDevices */
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { endpoint } = require('../connection/endpoint.ts')
const { operationError } = require('../../../shared/failure.cjs')
const { deviceOptions, overrides, preferences, presets } = require('../../../shared/device-options.cjs')

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return value !== null && typeof value === 'object'
}

/** @param {unknown} value @returns {value is number} */
function isTimestamp(value) {
  return Number.isSafeInteger(value)
}

// Never serialize a file list, login secret or the temporary session cache.
/** @param {unknown} value @returns {TransferSettings | undefined} */
function transferSettings(value) {
  if (!isObject(value) || (value.method !== 'sftp' && value.method !== 'shared')) return
  /** @type {TransferSettings} */
  const result = { method:value.method }
  if (typeof value.folder === 'string' && path.isAbsolute(value.folder) &&
      value.folder.length <= 4096 && !value.folder.includes('\0')) result.folder = value.folder
  if (typeof value.port === 'number' && Number.isInteger(value.port) && value.port >= 1 && value.port <= 65535 &&
      typeof value.username === 'string' && value.username.trim() && value.username.length <= 255 &&
      (value.directory === 'Downloads' || value.directory === 'Desktop' || value.directory === '.') &&
      typeof value.fingerprint === 'string' && /^SHA256:[a-zA-Z0-9+/]{43}$/.test(value.fingerprint)) {
    result.port = value.port
    result.username = value.username
    result.directory = value.directory
    result.fingerprint = value.fingerprint
  }
  if (value.method === 'shared' ? result.folder : result.fingerprint) return result
}

// Keep a separate, explicit set of fields for disk and the home renderer.
/** @param {Record<string, unknown>} input @returns {Profile} */
function profile(input) {
  const { name, host, port, username, mode } = endpoint(input)
  const id = typeof input.id === 'string' && input.id ? input.id.slice(0, 320) : host + ':' + port
  const lastUsed = isTimestamp(input.lastUsed) ? input.lastUsed : 0
  /** @type {Profile} */
  const result = { id, name, host, port, username, mode,
    favorite: input.favorite === true, lastUsed }
  const transfer = transferSettings(input.transfer)
  if (transfer) result.transfer = transfer
  if (isTimestamp(input.lastSaved) && input.lastSaved > 0) result.lastSaved = input.lastSaved
  if (input.manualAddress === true) result.manualAddress = true
  if (isTimestamp(input.lastConnected) && input.lastConnected > 0) result.lastConnected = input.lastConnected
  const options = overrides(isObject(input.options) ? input.options : undefined)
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
    if (!/^(?!0{12}$|F{12}$)[A-F0-9]{12}$/.test(mac)) throw operationError('INVALID_REQUEST', '请检查设备的网卡 MAC 地址。')
    result.wakeMac = mac.replace(/(..)(?=.)/g, '$1:')
  }
  return result
}

/** @param {unknown} [data] @returns {State} */
function readSettings(data) {
  const raw = isObject(data) ? data : {}
  /** @type {Profile[]} */
  const recent = []
  /** @type {unknown[]} */
  const entries = Array.isArray(raw.recent) ? raw.recent : []
  for (const entry of entries) {
    if (!isObject(entry)) continue
    try { recent.push(profile(entry)) } catch { /* Ignore one incomplete record. */ }
  }
  return {
    binary: typeof raw.binary === 'string' ? raw.binary : '',
    preferences: preferences(isObject(raw.preferences) ? raw.preferences : undefined), recent
  }
}

/** @param {Endpoint} a @param {Endpoint} b */
function sameAddress(a, b) {
  return a.host.toLowerCase() === b.host.toLowerCase() && a.port === b.port
}

// Use sanitized profiles only. A manual address and a discovery service name
// can identify the same login, but one host can serve several accounts/modes.
/** @param {Endpoint} device */
function targetKey({ host, port, mode, username }) {
  return JSON.stringify([host.toLowerCase(), port, mode, username || ''])
}

// Old manual IDs are "host:port". An edited device keeps its ID, so a new
// device at the old address must never take over that ID or its credentials.
/** @param {Profile[]} recent @param {DeviceRequest} input @param {boolean} [saving] */
function resolveDevice(recent, input, saving = false) {
  const next = profile(input)
  const known = recent.some(item => item.id === next.id)
  // Keep explicitly selected existing rows independent, including legacy
  // duplicates which may have different settings and saved passwords.
  if (input.id && (known || saving)) return next
  if (saving) {
    if (recent.some(item => sameAddress(item, next))) {
      throw operationError('INVALID_REQUEST', '该地址和端口已保存，请在「最近使用」中编辑已有设备。')
    }
  } else {
    const key = targetKey(next)
    const existing = recent.find(item => targetKey(item) === key)
    if (existing) return { ...next, id:existing.id }
  }
  if (known) next.id = randomUUID()
  return next
}

/** @param {Profile[]} recent @param {DeviceRequest} input @param {number} now @param {boolean} saving */
function updateDevice(recent, input, now, saving) {
  const next = profile(input)
  const previous = recent.find(item => item.id === next.id)
  const moved = previous && !sameAddress(previous, next)
  const sameTarget = previous && targetKey(previous) === targetKey(next)
  // Existing rows for separate logins can still be renamed. A new or
  // changed identity must pass the usual duplicate-address check.
  if (saving && !sameTarget && recent.some(item => item.id !== next.id && sameAddress(item, next))) {
    throw operationError('INVALID_REQUEST', '该地址和端口已属于另一台设备，请检查主机名和端口。')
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

/** @param {Profile[]} recent @param {DeviceRequest} input @param {number} [now] */
function saveProfile(recent, input, now = Date.now()) {
  return updateDevice(recent, input, now, true)
}

// A live device must keep its profile even when older than the ordinary history limit.
/** @param {Profile[]} recent @param {ActiveDevices} [active] */
function trimHistory(recent, active) {
  let unpinned = 0
  return recent.filter(item => item.favorite || item.lastSaved || ++unpinned <= 20 || active?.has(item.id))
}

/** @param {Profile[]} recent @param {DeviceRequest} input @param {number} [now] @param {ActiveDevices} [active] */
function remember(recent, input, now = Date.now(), active) {
  return trimHistory(updateDevice(recent, input, now, false), active)
}

/** @param {Profile[]} recent @param {string} id @param {number} [when] */
function markConnected(recent, id, when = Date.now()) {
  return recent.map(device => device.id === id ? { ...device, lastConnected: when } : device)
}

/** @param {Profile[]} recent @param {string} id @param {'forget' | 'favorite'} action */
function editHistory(recent, id, action) {
  if (!recent.some(item => item.id === id)) throw operationError('INVALID_REQUEST', '找不到这条连接记录。')
  if (action === 'forget') return recent.filter(item => item.id !== id)
  if (action !== 'favorite') throw operationError('INVALID_REQUEST', '未知操作。')
  return recent.map(item => item.id === id ? { ...item, favorite: !item.favorite } : item)
}

/** @param {string} file @param {string} [legacyFile] @returns {Promise<{ state: State, migrationWarning?: string }>} */
async function loadSettings(file, legacyFile) {
  // A syntax error here belongs to the current profile's backup path in main.
  try {
    return { state: readSettings(JSON.parse(await fs.readFile(file, 'utf8'))) }
  } catch (error) {
    if (!isObject(error) || error.code !== 'ENOENT') throw error
  }
  if (!legacyFile) return { state: readSettings() }

  let state
  try {
    /** @type {unknown} */
    const old = JSON.parse(await fs.readFile(legacyFile, 'utf8'))
    if (!old || typeof old !== 'object' || Array.isArray(old)) throw Error('Invalid profile')
    state = readSettings(old)
  } catch (error) {
    return {
      state: readSettings(),
      migrationWarning: isObject(error) && error.code === 'ENOENT' ? '' : '无法读取旧版设置，已保留原文件并使用默认设置。'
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
    if (isObject(error) && error.code === 'EEXIST') return loadSettings(file)
    return { state, migrationWarning: '旧版设置已载入，但暂时无法保存到新目录。' }
  } finally {
    await fs.unlink(staged).catch(() => {})
  }
}

// Serialize read-modify-write operations from both windows. A failed write
// must not change the in-memory snapshot or block the next edit.
/** @param {string} file @param {string} [legacyFile] @returns {Promise<Store>} */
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
