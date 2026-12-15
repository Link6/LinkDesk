const root = require('../../root.cjs')
const fs = require('node:fs/promises')
const path = require('node:path')

const kinds = new Set(['ard', 'ard-high-performance', 'vnc', 'rdp'])
function endpoint(input) {
  const { mode } = input
  const host = String(input.host || '').trim().replace(/^\[(.*)\]$/, '$1')
  const port = Number(input.port)
  if (!kinds.has(mode) || !host || host.length > 253 || /[\s/\\?#@\x00-\x1f]/.test(host)) throw Error('请输入主机名或 IP 地址。')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('请输入有效端口。')
  const username = String(input.username || '').trim()
  if (mode !== 'vnc' && !username) throw Error('请输入远端账户名。')
  const name = String(input.name || host).trim().slice(0, 200) || host
  return { name, host, port, username: mode === 'vnc' ? '' : username, mode }
}
function target(input) {
  const device = endpoint(input)
  const { password } = input
  if (typeof password !== 'string' || /[\r\n\x00]/.test(password) || (!password && device.mode !== 'vnc')) throw Error('请检查远端密码。')
  return { ...device, password }
}

// Clean up stale files from desktop versions before 1.6. The embedded
// library never creates this directory, a master key, or a per-login config.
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
async function startGateway(native, input) {
  const device = target(input)
  let handle
  try {
    // N-API decodes these fields on the main thread before scheduling the
    // async work. Clear the JS copies without waiting for the server.
    const pending = native.start(Object.assign(device, {logo:path.join(root,'frontend/assets/brand.svg')}))
    device.password = ''
    input.password = ''
    handle = await pending
    const origin = handle.origin
    const cookie = handle.takeCookie()
    if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) ||
        new URL(origin).origin !== origin || !cookie) throw Error()
    const closed = handle.closed().catch(() => false)
    let stopping
    function stop() {
      if (!stopping) {
        handle.stop()
        stopping = closed.then(ok => { if (!ok) throw Error('内置会话未能正常关闭。') })
      }
      return stopping
    }
    return {origin, cookie, stop, closed}
  } catch {
    handle?.stop()
    throw Error('内置会话启动失败，请检查设备配置。')
  } finally {
    device.password = ''
    input.password = ''
  }
}
module.exports = { startGateway, target, endpoint, cleanSessions }
