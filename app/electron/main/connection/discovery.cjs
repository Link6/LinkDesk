// @ts-check
/** @import { ResponsePacket, MulticastDNS } from 'multicast-dns' */
/** @typedef {Pick<import('../../../../contracts/ipc.ts').Snapshot, 'devices' | 'problem'>} Discovery */
/**
 * @typedef {{ type: 'PTR', value: string } |
 *   { type: 'SRV', value: { host: string, port: number } } |
 *   { type: 'A', value: string } | { type: 'AAAA', value: string }} RecordData
 */
/** @typedef {RecordData & { name: string, seen: number, until: number }} CachedRecord */
/** @typedef {{ name: string, type: RecordData['type'] }} Question */
const os = require('node:os')
const net = require('node:net')
const multicast = require('multicast-dns')

const service = '_rfb._tcp.local'
/** @param {string} name */
const canonical = name => String(name || '').replace(/\.$/, '').toLowerCase()

// DNS-SD replies can split the service, endpoint, and address across packets.
class Directory {
  /** @type {Map<string, CachedRecord>} */
  records = new Map()

  /** @param {Partial<Pick<ResponsePacket, 'answers' | 'additionals'>>} packet */
  accept(packet, now = Date.now()) {
    const batch = [...(packet.answers || []), ...(packet.additionals || [])]
    for (const rr of batch) {
      if (rr.type === 'OPT' || rr.ttl === undefined || !Number.isInteger(rr.ttl) || rr.ttl < 0) continue
      const name = canonical(rr.name)
      /** @type {RecordData} */
      let data
      if (rr.type === 'PTR' && name === service && canonical(rr.data).endsWith('.' + service)) {
        data = { type: rr.type, value: rr.data.replace(/\.$/, '') }
      } else if (rr.type === 'SRV' && name.endsWith('.' + service) && Number.isInteger(rr.data?.port) &&
          rr.data.port > 0 && rr.data.port <= 65535) {
        const host = canonical(rr.data.target)
        if (!host.endsWith('.local')) continue
        data = { type: rr.type, value: { host, port: rr.data.port } }
      } else if (name.endsWith('.local') && (rr.type === 'A' || rr.type === 'AAAA') && net.isIP(rr.data)) {
        data = { type: rr.type, value: rr.data }
      } else continue
      const key = [data.type, name, data.type === 'PTR' ? canonical(data.value) : (data.type === 'SRV' ? '' : data.value)].join('|')
      if (rr.ttl === 0) { this.records.delete(key); continue }
      if (!this.records.has(key) && this.records.size >= 2048) continue
      // A cache-flush RR replaces older addresses of the same type. Preserve
      // siblings in this answer and the one-second mDNS multi-packet grace.
      if (rr.flush && (rr.type === 'A' || rr.type === 'AAAA')) {
        for (const old of this.records.values()) {
          if (old.name === name && old.type === rr.type && old.value !== data.value && old.seen < now - 1000) {
            old.until = Math.min(old.until, now + 1000)
          }
        }
      }
      this.records.set(key, { ...data, name, seen: now, until: now + Math.min(120, rr.ttl) * 1000 })
    }
  }

  snapshot(now = Date.now()) {
    for (const [key, rr] of this.records) if (rr.until <= now) this.records.delete(key)
    const records = [...this.records.values()]
    const hosts = records.filter(rr => rr.type === 'A' || rr.type === 'AAAA').sort((a, b) => b.seen - a.seen)
    /** @type {Discovery['devices']} */
    const devices = []
    /** @type {Map<string, Question>} */
    const questions = new Map()
    /** @param {string} name @param {Question['type']} type */
    const ask = (name, type) => questions.set(type + name, { name, type })
    for (const ptr of records.filter(rr => rr.type === 'PTR')) {
      const id = canonical(ptr.value)
      const record = this.records.get('SRV|' + id + '|')
      if (record?.type !== 'SRV') { ask(ptr.value, 'SRV'); continue }
      const srv = record.value
      const addresses = hosts.filter(rr => rr.name === srv.host)
      const address = addresses.find(rr => rr.type === 'A') || addresses.find(rr => !/^fe[89ab]/i.test(rr.value))
      if (!address) { ask(srv.host, 'A'); ask(srv.host, 'AAAA') }
      devices.push({ id, name: ptr.value.slice(0, -(service.length + 1)), host: address?.value || srv.host, port: srv.port })
    }
    return { devices: devices.sort((a, b) => a.name.localeCompare(b.name)), questions: [...questions.values()] }
  }
}

/** @param {(state: Discovery) => void} notify */
function discover(notify) {
  let directory = new Directory()
  /** @type {MulticastDNS[]} */
  let sockets = []
  /** @type {string | undefined} */
  let interfaces
  let lastSent = ''
  let round = 0
  /** @type {Set<string>} */
  const errors = new Set()
  /** @type {Map<string, number>} */
  const asked = new Map()
  function tick(force = false) {
    const current = [...new Set(Object.values(os.networkInterfaces()).flat()
      .flatMap(item => item && !item.internal && item.family === 'IPv4' ? [item.address] : []))].sort()
    if (current.join() !== interfaces) {
      interfaces = current.join()
      for (const socket of sockets) socket.destroy()
      directory = new Directory()
      asked.clear()
      errors.clear()
      sockets = current.map(address => {
        const socket = multicast({ interface: address, bind: '0.0.0.0' })
        socket.on('error', () => errors.add(address))
        socket.on('warning', error => { if ('code' in error && error.code) errors.add(address) })
        socket.on('response', packet => { directory.accept(packet) })
        return socket
      })
      force = true
    }
    const now = Date.now()
    const { devices, questions } = directory.snapshot(now)
    const outgoing = questions.filter(q => now - (asked.get(q.type + q.name) || 0) >= 3000).slice(0, 64)
    for (const q of outgoing) asked.set(q.type + q.name, now)
    for (const [key, time] of asked) if (now - time > 120000) asked.delete(key)
    if (force || round++ % 20 === 0) outgoing.unshift({ name: service, type: 'PTR' })
    if (outgoing.length) for (const socket of sockets) socket.query(outgoing)
    const problem = !current.length ? '未找到可用的 IPv4 局域网接口。' :
      errors.size === current.length ? '局域网发现不可用，请检查本地网络权限或防火墙后重新查找。' : ''
    const state = { devices, problem }
    if (force || JSON.stringify(state) !== lastSent) {
      lastSent = JSON.stringify(state)
      notify(state)
    }
  }
  const timer = setInterval(tick, 1000)
  tick(true)
  return {
    refresh() { interfaces = undefined; tick(true) },
    close() { clearInterval(timer); for (const socket of sockets) socket.destroy() }
  }
}
module.exports = { Directory, discover }
