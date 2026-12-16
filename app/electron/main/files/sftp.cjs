// @ts-check
/** @import { Client, SFTPWrapper, PasswordAuthMethod, VerifyCallback } from 'ssh2' */
/** @import { FileDialogDetails } from '../../../../contracts/file-dialog.ts' */
/** @import { FailureCode } from '../../../../contracts/ipc.ts' */
/** @import { TransferProgress } from '../../../../contracts/viewer-ui.ts' */
/** @typedef {Pick<FileDialogDetails, 'host' | 'username' | 'files'> & Partial<Pick<FileDialogDetails, 'port' | 'directory'>> & {
 *   password: string, signal?: AbortSignal, confirmHost(key: string): Promise<boolean>,
 *   onProgress?(update: TransferProgress): void
 * }} Upload */
/** @typedef {Required<Pick<Upload, 'host' | 'port' | 'username' | 'password' | 'signal' | 'confirmHost'>>} Connection */
/** @typedef {{ source: string, before: import('node:fs').Stats }} LocalFile */
/** @typedef {{
 *   create(path: string): Promise<Buffer>,
 *   exists(path: string): Promise<boolean>,
 *   write(handle: Buffer, buffer: Buffer, offset: number, length: number, position: number): Promise<void>,
 *   close(handle: Buffer): Promise<void>,
 *   unlink(path: string): Promise<void>
 * }} RemoteFiles */

const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const { createHash } = require('node:crypto')
const path = require('node:path')

// Do not pass through library messages. Filesystem errors contain local paths,
// and a server can put arbitrary text in an SSH disconnect or SFTP error.
class TransferError extends Error {
  /** @param {string} message @param {Extract<FailureCode, 'AUTH_FAILED' | 'TRANSFER_FAILED'>} [code] */
  constructor(message, code = 'TRANSFER_FAILED') {
    super(message)
    this.code = code
  }
}
const unavailable = () => new TransferError('无法连接 SFTP，请检查远程登录、端口和网络。')
const disconnected = () => new TransferError('SFTP 连接中断，请检查远端目录后重试。')
const badFile = () => new TransferError('文件不可读或已更改，请重新选择普通文件。')
const cannotWrite = () => new TransferError('无法写入远端，请检查目标目录、写入权限和可用空间。')

/** @param {Client} client @param {Connection} options @returns {Promise<RemoteFiles>} */
async function connect(client, { host, port, username, password, confirmHost, signal }) {
  let closed = false
  /** @type {SFTPWrapper | undefined} */
  let channel
  /** @type {NodeJS.Timeout | undefined} */
  let timer
  /** @type {string | undefined} */
  let fingerprint
  /** @type {PromiseWithResolvers<void>} */
  const ready = Promise.withResolvers()
  /** @param {unknown} error */
  function fail(error) {
    if (closed) return
    closed = true
    password = ''
    ready.reject(error)
    client.destroy()
  }
  /** @param {number} ms @param {TransferError} error */
  function deadline(ms, error) {
    clearTimeout(timer)
    timer = setTimeout(() => fail(error), ms)
  }
  const abort = () => fail(signal.reason)
  signal.addEventListener('abort', abort, { once:true })
  client.on('error', err => fail(err.level === 'client-authentication'
    ? new TransferError('SFTP 登录失败，请检查账户、密码和远程登录权限。', 'AUTH_FAILED')
    : channel ? disconnected() : unavailable()))
  client.on('close', () => fail(channel ? disconnected() : unavailable()))
  client.once('ready', () => {
    if (closed) return
    client.sftp((err, sftp) => {
      if (closed) return
      if (err) return fail(new TransferError('此设备未提供 SFTP 文件传输。'))
      channel = sftp
      channel.on('error', () => fail(disconnected()))
      channel.on('close', () => fail(disconnected()))
      ready.resolve()
    })
  })
  try {
    deadline(15000, unavailable())
    client.connect({
      host, port, username, readyTimeout:0, keepaliveInterval:10000, keepaliveCountMax:3,
      /** @param {Buffer} key @param {VerifyCallback} verify */
      hostVerifier(key, verify) {
        const hash = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
        if (closed) return false
        if (fingerprint) return fingerprint === hash
        deadline(90000, new TransferError('确认设备指纹超时，请重新发送。'))
        // ssh2 treats a returned Promise as an immediate approval. Return
        // undefined and call its callback only after the user's decision.
        Promise.resolve().then(() => confirmHost(hash)).then(accepted => {
          if (closed) return
          if (accepted !== true) return fail(new TransferError('未确认设备指纹，已停止发送。'))
          fingerprint = hash
          deadline(20000, unavailable())
          verify(true)
        }).catch(() => fail(new TransferError('无法确认设备指纹，已停止发送。')))
      },
      /** @returns {PasswordAuthMethod | false} */
      authHandler() {
        if (closed || !fingerprint || !password) return false
        /** @type {PasswordAuthMethod} */
        const auth = { type:'password', username, password }
        password = ''
        return auth
      }
    })
    await ready.promise
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    password = ''
  }
  /**
   * @template T
   * @param {(sftp: SFTPWrapper, done: (err: Error | null | undefined, result: T) => void) => void} dispatch
   * @returns {Promise<T>}
   */
  function request(dispatch) {
    return new Promise((resolve, reject) => {
      if (closed || !channel) return reject(disconnected())
      const timeout = setTimeout(() => {
        fail(disconnected())
        reject(disconnected())
      }, signal.aborted ? 2000 : 30000)
      try {
        dispatch(channel, (err, result) => {
          clearTimeout(timeout)
          if (closed) reject(disconnected())
          else if (err) reject(err)
          else resolve(result)
        })
      } catch {
        clearTimeout(timeout)
        reject(disconnected())
      }
    })
  }
  return {
    create: file => request((sftp, done) => sftp.open(file, 'wx', 0o600, done)),
    exists: file => request((sftp, done) => sftp.lstat(file, (err, stats) => done(err, !!stats))),
    write: (handle, buffer, offset, length, position) =>
      request((sftp, done) => sftp.write(handle, buffer, offset, length, position, done)),
    close: handle => request((sftp, done) => sftp.close(handle, done)),
    unlink: file => request((sftp, done) => sftp.unlink(file, done))
  }
}

/** @param {RemoteFiles} files @param {string} directory @param {string} base @param {AbortSignal} signal */
async function reserve(files, directory, base, signal) {
  const { name, ext } = path.parse(base)
  for (let i = 0; i < 1000; i++) {
    signal.throwIfAborted()
    const filename = i ? name + ' (' + i + ')' + ext : base
    const remote = path.posix.join(directory, filename)
    try {
      const handle = await files.create(remote)
      return { filename, remote, handle }
    } catch (err) {
      // SFTP v3 uses generic FAILURE for an exclusive-create collision.
      // Only try a numbered name when an entry is actually present.
      if (!(err instanceof Error) || !('code' in err)) throw err
      if (err.code === 11) continue
      if (err.code !== 4) throw err
      if (!await files.exists(remote).catch(() => false)) throw err
    }
  }
  throw new TransferError('目标目录中的同名文件过多，请更改文件名。')
}

/**
 * @param {RemoteFiles} files @param {string} directory @param {LocalFile} local @param {AbortSignal} signal
 * @param {(update: Pick<TransferProgress, 'name' | 'bytes' | 'total'>) => void} progress
 */
async function put(files, directory, { source, before }, signal, progress) {
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0)
  const file = await fs.open(source, flags).catch(() => { throw badFile() })
  const check = async () => {
    const now = await file.stat()
    if (!now.isFile() || now.dev !== before.dev || now.ino !== before.ino ||
        now.size !== before.size || now.mtimeMs !== before.mtimeMs) throw badFile()
  }
  /** @type {Awaited<ReturnType<typeof reserve>> | null} */
  let slot = null
  try {
    await check()
    slot = await reserve(files, directory, path.basename(source), signal)
    const { handle, filename } = slot
    const total = before.size
    let bytes = 0, last = 0
    // Bound the memory and number of outstanding requests on slow links.
    // Wait for the entire batch before closing a cancelled file.
    const chunk = 30 * 1024
    const buffer = Buffer.allocUnsafe(Math.min(total, 8 * chunk))
    while (bytes < total) {
      signal.throwIfAborted()
      const { bytesRead } = await file.read(buffer, 0, Math.min(total - bytes, buffer.length), bytes)
      if (!bytesRead) throw badFile()
      signal.throwIfAborted()
      /** @type {Promise<void>[]} */
      const writes = []
      for (let i = 0; i < bytesRead; i += chunk) {
        writes.push(files.write(handle, buffer, i, Math.min(chunk, bytesRead - i), bytes + i))
      }
      const failed = (await Promise.allSettled(writes)).find(r => r.status === 'rejected')
      if (failed) throw failed.reason
      bytes += bytesRead
      if (bytes < total && Date.now() - last >= 120) {
        progress({name:filename, bytes, total})
        last = Date.now()
      }
    }
    await check()
    signal.throwIfAborted()
    await files.close(handle)
    slot = null
    progress({name:filename, bytes, total})
    return filename
  } finally {
    await file.close().catch(() => {})
    if (slot) {
      await files.close(slot.handle).catch(() => {})
      await files.unlink(slot.remote).catch(() => {})
    }
  }
}

/** @param {Upload} options */
async function uploadFiles({host, port = 22, username, password, directory = 'Downloads', files,
  signal = new AbortController().signal, confirmHost, onProgress = () => {}}) {
  signal.throwIfAborted()
  if (typeof host !== 'string' || !host || /[\s/\\?#@\x00-\x1f]/.test(host) ||
      !Number.isInteger(port) || port < 1 || port > 65535 ||
      typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password ||
      !['Downloads','Desktop','.'].includes(directory) || typeof confirmHost !== 'function') {
    throw new TransferError('请检查 SFTP 账户、密码、端口和目标目录。')
  }
  if (!Array.isArray(files) || !files.length) throw badFile()
  /** @type {LocalFile[]} */
  const batch = []
  for (const source of files) {
    signal.throwIfAborted()
    if (typeof source !== 'string' || !path.isAbsolute(source) || /[\\/:\x00-\x1f]/.test(path.basename(source))) throw badFile()
    const before = await fs.lstat(source).catch(() => null)
    if (!before?.isFile()) throw badFile()
    batch.push({source, before})
  }
  signal.throwIfAborted()
  const { Client } = require('ssh2')
  const client = new Client()
  /** @type {NodeJS.Timeout | undefined} */
  let forced
  // Give in-flight writes time to finish and the channel time to unlink a
  // partial file. A stalled peer must not block cancellation indefinitely.
  const abort = () => { forced = setTimeout(() => client.destroy(), 3000) }
  const names = []
  try {
    const pending = connect(client, {host, port, username, password, confirmHost, signal})
    password = ''
    const remote = await pending
    signal.throwIfAborted()
    signal.addEventListener('abort', abort, {once:true})
    for (const [index, file] of batch.entries()) {
      signal.throwIfAborted()
      names.push(await put(remote, directory, file, signal,
        update => onProgress({index, count:batch.length, ...update})))
    }
    return { names }
  } catch (err) {
    signal.throwIfAborted()
    throw err instanceof TransferError ? err : cannotWrite()
  } finally {
    signal.removeEventListener('abort', abort)
    clearTimeout(forced)
    client.destroy()
  }
}
module.exports = { uploadFiles, TransferError }
