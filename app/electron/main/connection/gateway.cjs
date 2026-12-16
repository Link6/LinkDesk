// @ts-check
/** @import { Engine, NativeModule, NativeGateway } from './engine.ts' */
/** @import { EngineTarget } from './endpoint.ts' */
const root = require('../../root.cjs')
const fs = require('node:fs/promises')
const path = require('node:path')

const { target } = require('./endpoint.ts')

// Clean up stale files from desktop versions before 1.6. The embedded
// library never creates this directory, a master key, or a per-login config.
/** @param {string} root */
async function cleanSessions(root) {
  const info = await fs.lstat(root).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!info) return
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error('临时会话目录不可用。')
  if (process.getuid) {
    if (info.uid !== process.getuid()) throw Error('临时会话目录不属于当前用户。')
    if (info.mode & 0o077) await fs.chmod(root, 0o700)
  }
  for (const entry of await fs.readdir(root, { withFileTypes:true })) {
    if (!entry.isDirectory() || !/^linkdesk-session-[a-zA-Z0-9]{6}$/.test(entry.name)) continue
    const dir = path.join(root,entry.name)
    for (const name of ['master','session.toml']) {
      await fs.unlink(path.join(dir,name)).catch(error => { if (error.code !== 'ENOENT') throw error })
    }
    await fs.rmdir(dir).catch(error => { if (error.code !== 'ENOTEMPTY') throw error })
  }
}

/**
 * @param {NativeModule} native
 * @param {EngineTarget} input
 * @returns {Promise<Engine>}
 */
async function startGateway(native, input) {
  const device = target(input)
  /** @type {NativeGateway | undefined} */
  let handle
  try {
    // N-API decodes these fields on the main thread before scheduling the
    // async work. Clear the JS copies without waiting for the server.
    const pending = native.start(Object.assign(device, {logo:path.join(root,'frontend/assets/brand.svg')}))
    device.password = ''
    input.password = ''
    const active = await pending
    handle = active
    const origin = handle.origin
    let cookie = handle.takeCookie()
    if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) ||
        new URL(origin).origin !== origin || !cookie) throw Error()
    // The primary consumes the handoff once. A second display shares its partition.
    function takeCookie() {
      if (!cookie) throw Object.assign(Error('内置会话已结束。'), { code:'SESSION_CLOSED' })
      const value = cookie
      cookie = ''
      return value
    }
    const closed = handle.closed().catch(() => false).finally(() => { cookie = '' })
    /** @type {Promise<void> | undefined} */
    let stopping
    function stop() {
      if (!stopping) {
        cookie = ''
        active.stop()
        stopping = closed.then(ok => { if (!ok) throw Error('内置会话未能正常关闭。') })
      }
      return stopping
    }
    return { origin, takeCookie, stop, closed,
      fileClipboard: {
        clipboardFiles: since => active.clipboardFiles(since),
        finderSelection: since => active.finderSelection(since),
        clipboardVersion: () => active.clipboardVersion(),
        writeClipboardFiles: (version, files) => active.writeClipboardFiles(version,files)
      },
      openFileCopy: (id, upload, clipboard) => active.openFileCopy?.(id, upload, clipboard) ?? Promise.resolve(null) }
  } catch {
    try { handle?.stop() } catch { /* Report only the public startup failure. */ }
    throw Object.assign(Error('内置会话启动失败，请检查设备配置。'), { code:'ENGINE_EXITED' })
  } finally {
    device.password = ''
    input.password = ''
  }
}
module.exports = { startGateway, cleanSessions }
