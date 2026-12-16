// @ts-check
/** @import { Device, DeviceRequest, Endpoint } from '../../../../contracts/device.ts' */
const net = require('node:net')
const dgram = require('node:dgram')
const { performance } = require('node:perf_hooks')
const { endpoint } = require('./endpoint.ts')
const { operationError } = require('../../../shared/failure.cjs')

/** @param {string} address */
function magicPacket(address) {
  const mac = String(address).replace(/[-:]/g, '')
  if (!/^[0-9a-f]{12}$/i.test(mac) || /^(0{12}|f{12})$/i.test(mac)) {
    throw operationError('INVALID_REQUEST', '请填写正确的设备 MAC 地址。')
  }
  return Buffer.from('ff'.repeat(6) + mac.repeat(16), 'hex')
}
/** @param {string} mac */
async function wake(mac) {
  const data = magicPacket(mac)
  const socket = dgram.createSocket('udp4')
  try {
    await new Promise((resolve, reject) => {
      socket.once('error', reject)
      socket.bind(0, () => {
        try {
          socket.setBroadcast(true)
          socket.send(data, 9, '255.255.255.255', error => error ? reject(error) : resolve(undefined))
        } catch (error) { reject(error) }
      })
    })
  } finally { socket.close() }
  return { message: '唤醒包已发送，请稍后连接。' }
}
// Only for a device the user has explicitly selected. Never retry a failed login.
/**
 * @param {Pick<Endpoint, 'host' | 'port'>} address
 * @param {AbortSignal} [signal]
 * @returns {Promise<number>}
 */
function connectTime({ host, port }, signal) {
  return new Promise((resolve, reject) => {
    const start = performance.now()
    signal?.throwIfAborted()
    const socket = net.connect({ host, port })
    const timeout = () => finish({ code: 'ETIMEDOUT' })
    const cancel = () => finish({ code: 'ABORT_ERR' })
    const timer = setTimeout(timeout, 3500)
    /** @param {NodeJS.ErrnoException | { code: string }} [err] */
    function finish(err) {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      socket.destroy()
      if (err) reject(Object.assign(Error('无法连接设备，请检查地址和网络。'), { code: err.code }))
      else resolve(Math.round((performance.now() - start) * 10) / 10)
    }
    socket.once('error', finish)
    socket.once('connect', () => finish())
    signal?.addEventListener('abort', cancel, { once:true })
  })
}
/**
 * @param {DeviceRequest} input
 * @param {Device} profile
 * @param {{ measure?: typeof connectTime, signal?: AbortSignal }} [options]
 * @returns {Promise<{ device: import('./endpoint.ts').Destination, backup?: boolean, ms?: number }>}
 */
async function route(input, profile, { measure = connectTime, signal = undefined } = {}) {
  signal?.throwIfAborted()
  const primary = endpoint(input)
  if (!input.useBackup && !profile.autoBackup) return { device: primary }
  if (!profile.backupHost) throw operationError('INVALID_REQUEST', '请填写备用地址。')
  const backup = endpoint({ ...primary, host: profile.backupHost, port: profile.backupPort || primary.port })
  if (!input.useBackup) {
    try { return { device: primary, ms: await measure(primary, signal) } }
    catch { signal?.throwIfAborted() }
  }
  return { device: backup, backup: true }
}
module.exports = { route, connectTime, wake, magicPacket }
