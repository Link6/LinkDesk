// @ts-check
// Main process only. No renderer accessor for stored bytes or decrypted text.
/** @import { Login, PendingSave, Ticket, Vault } from '../application/storage.ts' */
/** @typedef {Pick<Electron.SafeStorage, 'isAsyncEncryptionAvailable' | 'encryptStringAsync' | 'decryptStringAsync'>} Encryption */
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { endpoint, target } = require('../connection/endpoint.ts')
const { operationError } = require('../../../shared/failure.cjs')

const unavailable = '系统加密存储不可用，请取消保存并手动输入密码。'
const unreadable = '保存的密码不可用或设备信息已改变。请手动输入或删除原密码。'
const fileFailure = '密码存储操作失败，请检查当前用户的数据目录。'
/** @param {string} value */
const digest = value => createHash('sha256').update(value).digest('hex')
const filename = /^[0-9a-f]{64}-[0-9a-f]{64}\.bin$/
const staged = /^[0-9a-f-]{36}\.part$/
const maxBytes = 128 * 1024

/** @param {Login} record */
function scope(record) {
  const { host, port, mode, username } = endpoint(record)
  if (typeof record.id !== 'string' || !record.id) throw operationError('INVALID_REQUEST', unreadable)
  return digest(JSON.stringify(['LinkDesk/v1', record.id, host.toLowerCase(), port, mode, username]))
}
/** @param {Login} record */
function nameOf(record) {
  return digest(record.id) + '-' + scope(record) + '.bin'
}

/** @param {string} directory @param {Encryption} crypto @param {NodeJS.Platform} [platform] @returns {Promise<Vault>} */
async function openVault(directory, crypto, platform = process.platform) {
  // macOS can wait for a Keychain prompt. Defer that prompt until the user
  // actually requests a password operation, so it cannot block the home window.
  let available = platform === 'darwin' && typeof crypto.isAsyncEncryptionAvailable === 'function' &&
    typeof crypto.encryptStringAsync === 'function' && typeof crypto.decryptStringAsync === 'function'
  /** @type {Set<string>} */
  const names = new Set()
  /** @type {Map<string, number>} */
  const revoked = new Map()
  let cleared = 0
  let queue = Promise.resolve()
  /** @template T @param {() => Promise<T>} work */
  function run(work) {
    const task = queue.then(work)
    // Keep a completion barrier only. A successful read belongs to its caller.
    queue = task.then(() => {}, () => {})
    return task
  }
  /** @param {Ticket} ticket */
  function valid(ticket) {
    return ticket && ticket.epoch === cleared && ticket.version === (revoked.get(ticket.id) ?? 0)
  }
  /** @param {Login} record @returns {Ticket} */
  function ticket(record) {
    return { id:record.id, name:nameOf(record), epoch:cleared, version:revoked.get(record.id) ?? 0 }
  }
  async function list() {
    try {
      const info = await fs.lstat(directory)
      if (!info.isDirectory() || info.isSymbolicLink()) throw Error(fileFailure)
      return await fs.readdir(directory)
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') return []
      throw operationError('STORAGE_ERROR', fileFailure)
    }
  }
  for (const name of await list()) if (filename.test(name)) names.add(name)
  async function checkEncryption() {
    try { return await crypto.isAsyncEncryptionAvailable() === true }
    catch { return false }
  }
  if (platform === 'win32') available = await checkEncryption()
  /** @type {Promise<boolean> | undefined} */
  let keychain
  async function requireEncryption() {
    if (platform === 'darwin' && available) {
      keychain ??= checkEncryption()
      available = await keychain
    }
    if (!available) throw operationError('STORAGE_ERROR', unavailable)
  }

  /** @param {Login} record */
  function has(record) { return names.has(nameOf(record)) }
  // The ticket is created before any asynchronous work. Forgetting a password
  // invalidates even an in-flight save awaiting login or a later retry.
  /** @param {Login} record */
  function begin(record) {
    if (!available) throw operationError('STORAGE_ERROR', unavailable)
    return ticket(record)
  }
  /** @param {Login} record @param {string | undefined} password @param {Ticket} request @returns {Promise<PendingSave>} */
  async function seal(record, password, request) {
    if (!valid(request) || request.name !== nameOf(record)) throw operationError('INVALID_REQUEST', unreadable)
    if (!password || typeof password !== 'string' || !password.isWellFormed() ||
        Buffer.byteLength(password) > 16384 || /[\r\n\x00]/.test(password)) {
      throw operationError('INVALID_REQUEST', '无法保存该密码，请检查长度和字符。')
    }
    await requireEncryption()
    try {
      const bytes = await crypto.encryptStringAsync(JSON.stringify({ scope:scope(record), password }))
      if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > maxBytes) throw Error()
      return { ...request, bytes }
    } catch { throw operationError('STORAGE_ERROR', unavailable) }
  }
  /** @param {Login} record @param {Ticket} request */
  function read(record, request) {
    return run(async () => {
      if (!valid(request) || request.name !== nameOf(record)) throw operationError('INVALID_REQUEST', unreadable)
      if (!has(record)) throw operationError('STORAGE_ERROR', unreadable)
      await requireEncryption()
      try {
        const file = path.join(directory, request.name)
        const stat = await fs.lstat(file)
        if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) throw Error()
        const result = await crypto.decryptStringAsync(await fs.readFile(file))
        /** @type {unknown} */
        const saved = JSON.parse(result.result)
        if (!saved || typeof saved !== 'object' || !('scope' in saved) || saved.scope !== scope(record) ||
            !('password' in saved) || typeof saved.password !== 'string' || !saved.password || !valid(request)) throw Error()
        const password = target({ ...record, password:saved.password }).password
        return { password, rotate: !!result.shouldReEncrypt }
      } catch { throw operationError('STORAGE_ERROR', unreadable) }
    })
  }
  /** @param {PendingSave} pending @param {Login | undefined} current */
  function commit(pending, current) {
    return run(async () => {
      if (!valid(pending) || !current || pending.name !== nameOf(current)) return false
      const tmp = path.join(directory, randomUUID() + '.part')
      try {
        await fs.mkdir(directory, { recursive:true, mode:0o700 })
        await list()
        await fs.writeFile(tmp, pending.bytes, { flag:'wx', mode:0o600, flush:true })
        if (!valid(pending)) return false
        await fs.rename(tmp, path.join(directory, pending.name))
        names.add(pending.name)
        return true
      } catch { throw operationError('STORAGE_ERROR', fileFailure) }
      finally { await fs.unlink(tmp).catch(() => {}) }
    })
  }
  /** @param {(name: string) => boolean} matches */
  function removeWhere(matches) {
    return run(async () => {
      try {
        for (const name of await list()) {
          if (staged.test(name) || (filename.test(name) && matches(name))) {
            await fs.unlink(path.join(directory, name))
          }
        }
        for (const name of names) if (matches(name)) names.delete(name)
      } catch { throw operationError('STORAGE_ERROR', fileFailure) }
    })
  }
  /** @param {string} id */
  function forget(id) {
    revoked.set(id, (revoked.get(id) ?? 0) + 1)
    const prefix = digest(id) + '-'
    return removeWhere(name => name.startsWith(prefix))
  }
  function clear() {
    cleared++
    return removeWhere(() => true)
  }
  /** @param {Login[]} records */
  function prune(records) {
    const keep = new Set(records.map(nameOf))
    return removeWhere(name => !keep.has(name))
  }
  return { get available() { return available }, has, begin, seal, read, commit, forget, clear, prune, flush: () => queue }
}
module.exports = { openVault, scope }
