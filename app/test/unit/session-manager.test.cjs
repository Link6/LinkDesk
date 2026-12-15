const test = require('node:test')
const assert = require('node:assert/strict')
const { createSessionManager } = require('../../electron/main/application/session-manager.cjs')

const device = (id = 'one') => ({ id, host: id + '.example', port:5900, mode:'vnc', password:'' })
function fixture() {
  const calls = []
  const store = {
    value: { recent:[], preferences:{ autoPing:false } },
    async change(fn) { Object.assign(this.value, fn(this.value)) },
    flush() { calls.push('store flushed') }
  }
  const vault = {
    async commit() { calls.push('commit'); return true },
    async prune() {},
    flush() { calls.push('vault flushed') }
  }
  const windows = {
    focus(win) { calls.push('focus ' + win.id) },
    async open(c, closed) {
      let destroyed = false
      function close() { destroyed = true; closed(c) }
      c.win = { id:c.id, isDestroyed:() => destroyed, close, destroy:close, webContents:{ send() {} } }
      return { win:c.win }
    },
    async show() {},
    cancel(c) { calls.push('cancel ' + c.id) }
  }
  const connection = {
    async prepare(_, record) {
      const { promise, resolve } = Promise.withResolvers()
      const engine = { closed:promise, finish:resolve, async stop() { calls.push('stop ' + record.id); resolve() } }
      return { device:record, engine, pendingSave:{} }
    },
    openFiles() { return { close() { calls.push('files closed') } } }
  }
  const sessions = createSessionManager({
    home:{ id:'home', isVisible:() => true }, store, vault, windows, connection,
    notify:channel => calls.push(channel), update() {}, onOpen() {}, publishDevices() {}
  })
  return { calls, windows, connection, sessions, store, vault }
}

test('pending, active, secondary and stale windows cannot duplicate a session or commit twice', async () => {
  const { sessions, calls, store } = fixture()
  const first = sessions.deviceAction(device())
  await assert.rejects(sessions.deviceAction(device()), /正在处理/)
  await first
  await sessions.deviceAction(device())
  assert.deepEqual(calls, ['focus one'])
  await assert.rejects(sessions.deviceAction(device(), assert.fail), /正在使用/)
  const c = sessions.get('one')
  await sessions.status({status:'connected'}, { c, secondary:true })
  assert.equal(c.active.status, 'connecting')
  await Promise.all([1,2].map(() => sessions.status({status:'connected'}, { c })))
  assert.ok(store.value.recent[0].lastConnected)
  assert.equal(calls.filter(x => x === 'commit').length, 1)
  c.win.close()
  await sessions.deviceAction(device())
  await sessions.status({status:'failed'}, { c })
  assert.equal(sessions.get('one').active.status, 'connecting')
  await assert.rejects(sessions.setOptions(c, { zoom:'200' }), /已关闭/)
  await sessions.shutdown()
  assert.equal(calls.filter(x => x === 'stop one').length, 2)
})

test('history rotation keeps preferences writable while connected and trims after close', async () => {
  const { sessions, store } = fixture()
  await sessions.deviceAction(device())
  const first = sessions.get('one')
  for (let i = 0; i < 22; i++) {
    const input = device(String(i))
    await sessions.deviceAction(input)
    sessions.get(input.id).win.close()
  }
  assert.equal(store.value.recent.length, 21)
  await sessions.setOptions(first, { zoom:'150' })
  assert.equal(store.value.recent.at(-1).options.zoom, '150')
  first.win.close()
  await sessions.shutdown()
  assert.equal(store.value.recent.length, 20)
  assert.ok(!store.value.recent.some(row => row.id === 'one'))
})

test('load failure and synchronous window close release resources once', async () => {
  const { sessions, windows, calls } = fixture()
  windows.show = async () => { throw Error('load failed') }
  await assert.rejects(sessions.deviceAction(device()), /load failed/)
  assert.equal(sessions.occupied(), false)
  assert.equal(calls.filter(x => x === 'stop one').length, 1)
  assert.equal(calls.filter(x => x === 'files closed').length, 1)
})

test('engine exit closes only its own session and shutdown drains the rest', async () => {
  const { sessions, calls } = fixture()
  await Promise.all([sessions.deviceAction(device()), sessions.deviceAction(device('other'))])
  const first = sessions.get('one')
  first.engine.finish(false)
  await first.engine.closed
  assert.deepEqual(sessions.tabs().map(tab => tab.id), ['other'])
  await sessions.shutdown()
  assert.deepEqual(calls.filter(x => x.startsWith('stop')), ['stop one','stop other'])
  assert.equal(sessions.occupied(), false)
})

test('shutdown waits for in-flight preparation, stops its engine and refuses new work', async () => {
  const { sessions, calls, connection } = fixture()
  const wait = Promise.withResolvers()
  const prepare = connection.prepare
  connection.prepare = async (...args) => { await wait.promise; return prepare(...args) }
  const action = sessions.deviceAction(device())
  const done = sessions.shutdown()
  await assert.rejects(sessions.deviceAction(device('two')), /正在关闭/)
  wait.resolve()
  await assert.rejects(action, /正在关闭/)
  await done
  assert.deepEqual(calls, ['cancel one','stop one','store flushed','vault flushed'])
})

test('shutdown waits for the complete status write before flushing storage', async () => {
  const { sessions, calls, vault } = fixture()
  const wait = Promise.withResolvers()
  const started = Promise.withResolvers()
  vault.commit = async () => {
    started.resolve()
    await wait.promise
    calls.push('committed')
    return true
  }
  await sessions.deviceAction(device())
  const save = sessions.status({status:'connected'}, { c:sessions.get('one') })
  await started.promise
  const done = sessions.shutdown()
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(!calls.includes('vault flushed'))
  wait.resolve()
  await Promise.all([save, done])
  assert.ok(calls.indexOf('committed') < calls.indexOf('vault flushed'))
})
