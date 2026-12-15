// Main process only. No renderer accessor for stored bytes or decrypted text.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { endpoint, target } = require('../connection/gateway.cjs')

const unavailable = '系统加密存储不可用，请取消保存并手动输入密码。'
const unreadable = '保存的密码不可用或设备信息已改变。请手动输入或删除原密码。'
const fileFailure = '密码存储操作失败，请检查当前用户的数据目录。'
const digest = value => createHash('sha256').update(value).digest('hex')
const filename = /^[0-9a-f]{64}-[0-9a-f]{64}\.bin$/
const staged = /^[0-9a-f-]{36}\.part$/
const maxBytes = 128 * 1024

function scope(record) {
  const { host, port, mode, username } = endpoint(record)
  if (typeof record.id !== 'string' || !record.id) throw Error(unreadable)
  return digest(JSON.stringify(['LinkDesk/v1', record.id, host.toLowerCase(), port, mode, username]))
}
function nameOf(record) {
  return digest(record.id) + '-' + scope(record) + '.bin'
}

async function openVault(directory, crypto, platform = process.platform) {
  let available = false
  const names = new Set()
  const revoked = new Map()
  let cleared = 0
  let queue = Promise.resolve()
  function run(work) {
    const task = queue.then(work)
    queue = task.catch(() => {})
    return task
  }
  function valid(ticket) {
    return ticket && ticket.epoch === cleared && ticket.version === (revoked.get(ticket.id) ?? 0)
  }
  function ticket(record) {
    return { id:record.id, name:nameOf(record), epoch:cleared, version:revoked.get(record.id) ?? 0 }
  }
  async function list() {
    try {
      const info = await fs.lstat(directory)
      if (!info.isDirectory() || info.isSymbolicLink()) throw Error(fileFailure)
      return await fs.readdir(directory)
    } catch (err) {
      if (err.code === 'ENOENT') return []
      throw Error(fileFailure)
    }
  }
  for (const name of await list()) if (filename.test(name)) names.add(name)
  try {
    available = ['win32', 'darwin'].includes(platform) && await crypto.isAsyncEncryptionAvailable() === true
  } catch { /* Do not fall back to unprotected storage. */ }

  function has(record) { return names.has(nameOf(record)) }
  // The ticket is created before any asynchronous work. Forgetting a password
  // invalidates even an in-flight save awaiting login or a later retry.
  function begin(record) {
    if (!available) throw Error(unavailable)
    return ticket(record)
  }
  async function seal(record, password, request) {
    if (!available) throw Error(unavailable)
    if (!valid(request) || request.name !== nameOf(record)) throw Error(unreadable)
    if (!password || typeof password !== 'string' || !password.isWellFormed() ||
        Buffer.byteLength(password) > 16384 || /[\r\n\x00]/.test(password)) throw Error('无法保存该密码，请检查长度和字符。')
    try {
      const bytes = await crypto.encryptStringAsync(JSON.stringify({ scope:scope(record), password }))
      if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > maxBytes) throw Error()
      return { ...request, bytes }
    } catch { throw Error(unavailable) }
  }
  function read(record, request) {
    return run(async () => {
      if (!available) throw Error(unavailable)
      if (!valid(request) || request.name !== nameOf(record) || !has(record)) throw Error(unreadable)
      try {
        const file = path.join(directory, request.name)
        const stat = await fs.lstat(file)
        if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) throw Error()
        const result = await crypto.decryptStringAsync(await fs.readFile(file))
        const saved = JSON.parse(result.result)
        if (saved.scope !== scope(record) || !saved.password || !valid(request)) throw Error()
        const password = target({ ...record, password:saved.password }).password
        return { password, rotate: !!result.shouldReEncrypt }
      } catch { throw Error(unreadable) }
    })
  }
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
      } catch { throw Error(fileFailure) }
      finally { await fs.unlink(tmp).catch(() => {}) }
    })
  }
  function removeWhere(matches) {
    return run(async () => {
      try {
        for (const name of await list()) {
          if (staged.test(name) || (filename.test(name) && matches(name))) {
            await fs.unlink(path.join(directory, name))
          }
        }
        for (const name of names) if (matches(name)) names.delete(name)
      } catch { throw Error(fileFailure) }
    })
  }
  function forget(id) {
    revoked.set(id, (revoked.get(id) ?? 0) + 1)
    const prefix = digest(id) + '-'
    return removeWhere(name => name.startsWith(prefix))
  }
  function clear() {
    cleared++
    return removeWhere(() => true)
  }
  function prune(records) {
    const keep = new Set(records.map(nameOf))
    return removeWhere(name => !keep.has(name))
  }
  return { available, has, begin, seal, read, commit, forget, clear, prune, flush: () => queue }
}
module.exports = { openVault, scope }
