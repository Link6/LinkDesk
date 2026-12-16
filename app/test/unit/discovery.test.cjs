const test = require('node:test')
const assert = require('node:assert/strict')
const { Directory } = require('../../electron/main/connection/discovery.cjs')
const type = '_rfb._tcp.local', instance = '书房 Mac.' + type
const ptr = { type: 'PTR', name: type, data: instance, ttl: 120 }
const srv = { type: 'SRV', name: instance, data: { target: 'study.local', port: 5902 }, ttl: 120 }
const address = { type: 'A', name: 'study.local', data: '192.0.2.20', ttl: 60 }

test('split responses, repeated advertisements, expiry and goodbye', () => {
  const d = new Directory()
  d.accept({ answers: [ptr] }, 0)
  assert.deepEqual(d.snapshot(0).questions, [{ name: instance, type: 'SRV' }])
  d.accept({ answers: [srv] }, 1)
  assert.equal(d.snapshot(1).devices[0].host, 'study.local')
  d.accept({ answers: [ptr], additionals: [address] }, 2)
  const [found] = d.snapshot(2).devices
  assert.deepEqual(found, { id: instance.toLowerCase(), name: '书房 Mac', host: '192.0.2.20', port: 5902 })
  d.accept({ answers: [{ ...address, ttl: 0 }, { ...address, data: '192.0.2.40' }] }, 3)
  assert.equal(d.snapshot(4).devices[0].host, '192.0.2.40')
  assert.equal(d.snapshot(60004).devices[0].host, 'study.local')
  d.accept({ answers: [{ ...ptr, ttl: 0 }] }, 61000)
  assert.deepEqual(d.snapshot(61000).devices, [])
  d.accept({ answers: [ptr, srv, address] }, 62000)
  assert.deepEqual(d.snapshot(183000).devices, [])
})
test('unrelated services stay out of the list', () => {
  const d = new Directory()
  d.accept({ answers: [{ ...ptr, name: '_ipp._tcp.local' }, srv, address] })
  assert.deepEqual(d.snapshot().devices, [])
})
test('incomplete replies never leave a permanent address or malformed port in the cache', () => {
  const d = new Directory()
  d.accept({ answers:[ptr, srv, { ...address, ttl:undefined }] }, 0)
  assert.equal(d.snapshot(1).devices[0].host, 'study.local')
  d.accept({ answers:[{ ...srv, data:{ ...srv.data, port:5900.5 } }] }, 2)
  assert.equal(d.snapshot(3).devices[0].port, 5902)
})
test('only usable addresses for the advertised host can replace its local name', () => {
  const d = new Directory()
  const v6 = { ...address, type:'AAAA', data:'2001:db8::20' }
  d.accept({ answers:[ptr, srv, { ...v6, data:'fe80::1' }] }, 0)
  assert.equal(d.snapshot(0).devices[0].host, 'study.local')
  d.accept({ answers:[v6] }, 1)
  assert.equal(d.snapshot(1).devices[0].host, v6.data)
  d.accept({ answers:[address] }, 2)
  assert.equal(d.snapshot(2).devices[0].host, address.data)
})
