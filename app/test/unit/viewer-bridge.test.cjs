const test = require('node:test')
const assert = require('node:assert/strict')
const { createBridge } = require('../../electron/preload/viewer/bridge.ts')
const { bridgeVersion, events } = require('../../../contracts/viewer.ts')

function fixture(timeout) {
  const doc = new EventTarget()
  doc.documentElement = { dataset:{} }
  const send = (name, data) => doc.dispatchEvent(new CustomEvent(name, { detail: JSON.stringify(data) }))
  const bridge = createBridge(doc, timeout)
  return { doc, send, bridge }
}

test('only a compatible viewer reports state, independent of any DOM surface', () => {
  const { doc, send, bridge } = fixture()
  const seen = []
  const dispose = bridge.listen(s => seen.push(s.phase), () => seen.push('ready'), () => seen.push('second'))
  const state = { phase:'connected', connected:true, blocked:false }
  send(events.ready)
  send(events.state, state)
  assert.deepEqual(seen, [])
  doc.documentElement.dataset.linkdeskProtocol = bridgeVersion
  send(events.ready)
  doc.dispatchEvent(new CustomEvent(events.state, { detail:'invalid' }))
  send(events.state, { ...state, phase:'failed' })
  send(events.state, { ...state, phase:'unknown', connected:false })
  send(events.state, state)
  send(events.display, 2)
  dispose()
  send(events.state, state)
  assert.deepEqual(seen, ['ready','connected','second'])
})

test('commands match out-of-order replies, ignore malformed results and settle during teardown', async () => {
  const { doc, send, bridge } = fixture()
  const commands = []
  doc.documentElement.dataset.linkdeskProtocol = bridgeVersion
  doc.addEventListener(events.command, event => commands.push(JSON.parse(event.detail)))
  const dispose = bridge.listen(assert.fail, () => {}, assert.fail)
  const first = bridge.command('menu')
  const second = bridge.command('audio', { enabled:true })
  assert.deepEqual(commands, [{ id:1, action:'menu' }, { id:2, action:'audio', enabled:true }])
  send(events.result, { id:2, ok:false })
  send(events.result, { id:2, ok:true })
  send(events.result, { id:1, ok:false, error:'failed' })
  assert.equal((await second).ok, true)
  assert.equal((await first).error, 'failed')
  const third = bridge.command('release')
  dispose()
  assert.equal((await third).ok, false)
  assert.match((await bridge.command('menu')).error, /已关闭/)
  assert.equal(commands.length, 3, 'a retained window cannot send new commands')
})

test('an unresponsive viewer releases outstanding requests', async () => {
  const { bridge } = fixture(5)
  assert.equal((await bridge.command('menu')).ok, false)
})
