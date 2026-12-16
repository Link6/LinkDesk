const test = require('node:test')
const assert = require('node:assert/strict')
const { createSessionManager } = require('../../electron/main/application/session-manager.ts')
const { createDeviceOperations } = require('../../electron/main/application/device-operations.ts')
const { createDeviceService } = require('../../electron/main/application/device-service.ts')

const device = (id = 'one') => ({ id, host: id + '.example', port:5900, mode:'vnc', password:'' })
function fixture() {
  const calls = []
  const snapshots = []
  const opened = new Map()
  const operations = createDeviceOperations()
  const store = {
    value: { recent:[], preferences:{ autoPing:false } },
    async change(fn) { Object.assign(this.value, fn(this.value)) },
    flush() { calls.push('store flushed') }
  }
  const vault = {
    has() { return false },
    async commit() { calls.push('commit'); return true },
    async prune() {},
    flush() { calls.push('vault flushed') }
  }
  const windows = {
    focus(win) { calls.push('focus ' + win.id) },
    async open(c, closed) {
      let destroyed = false
      function close() { destroyed = true; closed(c) }
      const win = { id:c.id, isDestroyed:() => destroyed, close, destroy:close, webContents:{ send() {} } }
      opened.set(c.id, c)
      return { win }
    },
    async show() {}, hasViewers:() => false, async stopTransfers() {},
    send() {}, sendPrimary() {}, broadcast() {},
    closeSecondary(c) { calls.push('close secondary ' + c.id) },
    retire(c) { calls.push('retire ' + c.id) }
  }
  const connection = {
    async prepare(_, record) {
      const { promise, resolve } = Promise.withResolvers()
      const engine = { closed:promise, finish:resolve, async stop() { calls.push('stop ' + record.id); resolve() } }
      return { device:record, engine, pendingSave:{} }
    },
    openFiles() { return { retire() { calls.push('files closed') } } }
  }
  const sessions = createSessionManager({
    home:{ id:'home', isVisible:() => true }, store, vault, windows, connection,
    operations, notify:channel => calls.push(channel), publishDevices() {}
  })
  const devices = createDeviceService({ sessions, operations, store, vault, notify(name, data) {
    if (name === 'devices') snapshots.push(data)
  } })
  return { calls, windows, connection, sessions, store, vault, devices, opened, snapshots }
}

test('home snapshots publish the same readings for live sessions and recent devices without persisting them', async t => {
  const { sessions, connection, devices, store, opened, snapshots } = fixture()
  t.after(() => sessions.shutdown())
  const prepare = connection.prepare
  connection.prepare = async (...args) => ({ ...await prepare(...args), initial: { ms: 12, at: 1000 } })
  await sessions.deviceAction(device())
  store.value.recent[0].input = { mode:'custom', bindings:[] }
  store.value.recent[0].transfer = { method:'shared', folder:'local-folder' }
  devices.update()
  const snapshot = snapshots.at(-1)
  const expected = {
    ms: 12, at: 1000, error: null, level: 'good', checking: false, backup: false, auto: false,
    failures: 0, avg: 12, min: 12, max: 12, jitter: null, samples: [{ ms: 12, at: 1000, error: null }]
  }
  assert.deepEqual(snapshot.sessions[0].ping, expected)
  assert.deepEqual(snapshot.active.ping, expected)
  assert.deepEqual(snapshot.recent[0].ping, expected)
  assert.equal(Object.hasOwn(snapshot.recent[0], 'input'), false)
  assert.equal(Object.hasOwn(snapshot.recent[0], 'transfer'), false)
  assert.deepEqual(Object.keys(snapshot.scenes).sort(), ['coding', 'default', 'office', 'travel', 'video', 'watch'])
  assert.equal(Object.hasOwn(store.value.recent[0], 'ping'), false)
  opened.get('one').win.close()
  assert.equal(devices.snapshot().recent[0].ping, undefined)
  assert.equal(devices.snapshot().active, null)
})

test('pending, active, secondary and stale windows cannot duplicate a session or commit twice', async () => {
  const { opened, sessions, calls, store } = fixture()
  const first = sessions.deviceAction(device())
  await assert.rejects(sessions.deviceAction(device()), /正在处理/)
  await first
  await sessions.deviceAction(device())
  assert.deepEqual(calls, ['focus one'])
  await assert.rejects(sessions.deviceAction(device(), assert.fail), /正在使用/)
  const c = opened.get('one')
  await sessions.status({status:'connected'}, { c, secondary:true })
  assert.equal(c.active.status, 'connecting')
  await Promise.all([1,2].map(() => sessions.status({status:'connected'}, { c })))
  assert.ok(store.value.recent[0].lastConnected)
  assert.equal(calls.filter(x => x === 'commit').length, 1)
  c.win.close()
  await sessions.deviceAction(device())
  await sessions.status({status:'failed'}, { c })
  assert.equal(opened.get('one').active.status, 'connecting')
  await assert.rejects(sessions.setOptions(c, { zoom:'200' }), /已关闭/)
  await sessions.shutdown()
  assert.equal(calls.filter(x => x === 'stop one').length, 2)
})

test('manual and discovered requests share the same reservation, viewer and history in either order', async () => {
  const manual = { ...device(), id:undefined, host:'Desk.local' }
  const nearby = { ...device('desk._rfb._tcp.local'), host:'desk.local' }
  for (const [first, other] of [[manual, nearby], [nearby, manual]]) {
    const { sessions, calls, store } = fixture()
    const id = first.id || 'Desk.local:5900'
    const opening = sessions.deviceAction({ ...first })
    await assert.rejects(sessions.deviceAction({ ...other }), /正在处理/)
    await opening
    await sessions.deviceAction({ ...other })
    assert.deepEqual(calls, ['focus ' + id])
    assert.deepEqual(sessions.tabs().map(s => s.id), [id])
    assert.deepEqual(store.value.recent.map(r => r.id), [id])
    await sessions.shutdown()
  }
})

test('a discovery alias can reconnect without replacing the saved profile or adopting its route', async () => {
  const { sessions, store, devices, opened, connection } = fixture()
  const manual = { ...device(), id:undefined, name:'Work', backupHost:'backup.local', autoBackup:true,
    wakeMac:'AC:DE:48:00:11:FF', options:{ zoom:'150', clipboard:'off' } }
  const { id } = await sessions.deviceAction(manual, devices.saveOffline)
  await devices.edit(id, 'favorite')
  const [saved] = store.value.recent
  const prepare = connection.prepare
  connection.prepare = (input, record, signal) => {
    assert.equal(record.id, id)
    assert.equal(record.backupHost, undefined)
    return prepare(input, record, signal)
  }
  await sessions.deviceAction({ ...device(), id:'one._rfb._tcp.local', name:'Guest', options:{ zoom:'125' } })
  const c = opened.get(id)
  assert.equal(c.options.zoom, '125')
  assert.equal(c.options.clipboard, 'off')
  assert.equal(c.active.name, 'Guest')
  assert.ok(store.value.recent[0].lastUsed > 0)
  assert.deepEqual(store.value.recent, [{ ...saved, lastUsed:store.value.recent[0].lastUsed }])
  c.win.close()
  await sessions.deviceAction({ ...device(id), host:manual.host, name:'Edited', options:{ zoom:'100' } }, devices.saveOffline)
  assert.equal(store.value.recent[0].name, 'Edited')
  assert.equal(store.value.recent[0].options.zoom, '100')
  assert.equal(store.value.recent[0].backupHost, undefined)
  await sessions.shutdown()
})

test('an alias inherits saved settings before opening and a direct editor reset clears them', async t => {
  const { sessions, store, devices, opened, windows } = fixture()
  t.after(() => sessions.shutdown())
  const options = { scene:'travel', clipboard:'off', zoom:'150' }
  await sessions.deviceAction({ ...device(), options }, devices.saveOffline)
  const opening = []
  const open = windows.open
  windows.open = (c, closed) => {
    opening.push(c.options.clipboard)
    return open(c, closed)
  }
  for (const request of [
    { ...device(), id:undefined, options:{} },
    { ...device(), id:'nearby', options:{ scene:'coding' } },
    device()
  ]) {
    await sessions.deviceAction(request)
    const c = opened.get('one')
    assert.equal(c.options.clipboard, 'off')
    assert.equal(c.options.zoom, '150')
    assert.equal(c.options.scene, request.options?.scene ?? 'travel')
    assert.deepEqual(store.value.recent[0].options, options)
    c.win.close()
  }
  await sessions.deviceAction({ ...device(), options:{} })
  assert.equal(opened.get('one').options.clipboard, 'auto')
  assert.equal(store.value.recent[0].options, undefined)
  assert.deepEqual(opening, ['off','off','off','auto'])
})

test('viewer edits persist only the changed fields while other alias overrides expire on close', async t => {
  const { sessions, store, devices, opened, windows } = fixture()
  t.after(() => sessions.shutdown())
  const saved = { scene:'travel', clipboard:'off', zoom:'150', keyMode:'custom' }
  await sessions.deviceAction({ ...device(), options:saved }, devices.saveOffline)
  const temporary = Object.freeze({ scene:'office', zoom:'125', smartKeys:false, mini:true })
  await sessions.deviceAction({ ...device(), id:'nearby', options:temporary })
  const c = opened.get('one')
  const sent = []
  windows.send = (_, channel, options) => { if (channel === 'preferences') sent.push(options) }
  await sessions.setOptions(c, { quality:'smooth' })
  assert.equal(c.options.zoom, '125')
  assert.equal(c.options.scene, 'office')
  assert.equal(c.options.keyMode, 'native')
  assert.equal(c.options.clipboard, 'off')
  assert.equal(c.options.mini, true)
  assert.deepEqual(store.value.recent[0].options, { ...saved, quality:'smooth' })
  await sessions.setOptions(c, { keyMode:'developer', fullscreen:true })
  assert.equal(c.options.keyMode, 'developer')
  assert.equal(c.options.smartKeys, true)
  assert.equal(c.options.fullscreen, true)
  assert.equal(c.options.mini, false)
  assert.equal(c.options.zoom, '125')
  assert.equal(sent[0].keyMode, 'native')
  assert.deepEqual(sent[1], c.options)
  assert.deepEqual(store.value.recent[0].options, { ...saved, quality:'smooth', keyMode:'developer', fullscreen:true })
  c.win.close()
  store.value.preferences.autoStart = false
  await sessions.deviceAction(device())
  const reopened = opened.get('one').options
  assert.equal(reopened.zoom, '150')
  assert.equal(reopened.scene, 'travel')
  assert.equal(reopened.autoStart, false)
  assert.equal(reopened.keyMode, 'developer')
  assert.equal(reopened.quality, 'smooth')
})

test('an alias override is retired only when its replacement is durable', async t => {
  const { sessions, store, opened } = fixture()
  t.after(() => sessions.shutdown())
  await sessions.deviceAction({ ...device(), id:undefined, options:{ zoom:'150' } })
  const { id } = store.value.recent[0]
  assert.deepEqual(store.value.recent[0].options, { zoom:'150' })
  opened.get(id).win.close()
  await sessions.deviceAction({ ...device(), options:{ zoom:'125' } })
  const c = opened.get(id)
  const change = store.change
  store.change = async fn => { fn(store.value); throw Error('write failed') }
  await assert.rejects(sessions.setOptions(c, { zoom:'200' }), /write failed/)
  store.change = change
  await sessions.setOptions(c, { glass:'contrast' })
  assert.equal(c.options.zoom, '125')
  assert.deepEqual(store.value.recent[0].options, { zoom:'150', glass:'contrast' })
  await sessions.setOptions(c, { zoom:'200' })
  assert.equal(c.options.zoom, '200')
  assert.deepEqual(store.value.recent[0].options, { zoom:'200', glass:'contrast' })
})

test('an alternate ID cannot request a stored password by matching the original address', async () => {
  const { sessions, connection, vault, store } = fixture()
  const { createConnectionService } = require('../../electron/main/application/connection-service.ts')
  const saved = { ...device(), username:'' }
  store.value.recent = [saved]
  vault.begin = () => assert.fail('mismatched ID reached the vault')
  connection.prepare = createConnectionService({ vault, store }).prepare
  for (const id of [undefined, 'other._rfb._tcp.local']) {
    await assert.rejects(sessions.deviceAction({ ...saved, id, useSavedPassword:true }), /已保存的设备记录/)
  }
  assert.equal(sessions.busy(saved.id), false)
  await sessions.shutdown()
})

test('different login scopes at one address keep independent history and viewers', async () => {
  const { sessions, store, calls } = fixture()
  const login = { ...device(), id:undefined, mode:'ard', username:'user' }
  for (const patch of [{}, {username:'Other'}, {mode:'ard-high-performance'}, {port:5901}]) {
    await sessions.deviceAction({ ...login, ...patch })
  }
  assert.equal(sessions.tabs().length, 4)
  assert.equal(new Set(store.value.recent.map(item => item.id)).size, 4)
  await sessions.deviceAction({ ...login, username:'Other', id:'one._rfb._tcp.local' })
  assert.deepEqual(calls, ['focus ' + store.value.recent.find(r => r.username === 'Other').id])
  await sessions.shutdown()
})

test('a moved manual record cannot give two simultaneous attempts different locks at its old address', async () => {
  const { sessions, store } = fixture()
  const original = { ...device(), id:undefined }
  const moved = { ...device(), id:'one.example:5900', host:'moved.local' }
  store.value.recent = [moved]
  const opening = sessions.deviceAction({ ...original })
  await assert.rejects(sessions.deviceAction({ ...original }), /正在处理/)
  await opening
  assert.equal(sessions.tabs().length, 1)
  assert.notEqual(sessions.tabs()[0].id, moved.id)
  assert.equal(store.value.recent[1], moved)
  await sessions.shutdown()
})

test('history rotation keeps preferences writable while connected and trims after close', async () => {
  const { opened, sessions, store } = fixture()
  await sessions.deviceAction(device())
  const first = opened.get('one')
  for (let i = 0; i < 22; i++) {
    const input = device(String(i))
    await sessions.deviceAction(input)
    opened.get(input.id).win.close()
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
  const { opened, sessions, calls } = fixture()
  await Promise.all([sessions.deviceAction(device()), sessions.deviceAction(device('other'))])
  const first = opened.get('one')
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
  assert.deepEqual(calls, ['retire one','stop one','store flushed','vault flushed'])
})

test('shutdown waits for the complete status write before flushing storage', async () => {
  const { opened, sessions, calls, vault } = fixture()
  const wait = Promise.withResolvers()
  const started = Promise.withResolvers()
  vault.commit = async () => {
    started.resolve()
    await wait.promise
    calls.push('committed')
    return true
  }
  await sessions.deviceAction(device())
  const save = sessions.status({status:'connected'}, { c:opened.get('one') })
  await started.promise
  const done = sessions.shutdown()
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(!calls.includes('vault flushed'))
  wait.resolve()
  await Promise.all([save, done])
  assert.ok(calls.indexOf('committed') < calls.indexOf('vault flushed'))
})

const nextTurn = () => new Promise(resolve => setImmediate(resolve))

test('legacy duplicate rows keep their IDs but cannot bypass a live or stopping owner', async () => {
  const { sessions, calls, store, opened } = fixture()
  const a = { ...device(), username:'', name:'Manual' }
  const b = { ...a, id:'one._rfb._tcp.local', name:'Nearby' }
  store.value.recent = [a, b]
  await sessions.deviceAction({ ...a })
  await sessions.deviceAction({ ...b })
  assert.deepEqual(calls, ['focus one'])
  const closing = Promise.withResolvers()
  const owner = opened.get(a.id)
  owner.engine.stop = () => closing.promise
  owner.win.close()
  const next = sessions.deviceAction({ ...b })
  await nextTurn()
  assert.equal(opened.has(b.id), false)
  await assert.rejects(sessions.deviceAction({ ...a }), /正在处理/)
  closing.resolve()
  await next
  assert.deepEqual(sessions.tabs().map(s => s.id), [b.id])
  assert.deepEqual(store.value.recent.map(r => [r.id, r.name]), [[b.id, b.name], [a.id, a.name]])
  await sessions.shutdown()
})

test('reopening reserves the device until its previous stop finishes without delaying other devices', async () => {
  const { opened, sessions, connection } = fixture()
  await sessions.deviceAction(device())
  const first = opened.get('one')
  const stopping = Promise.withResolvers()
  first.engine.stop = () => stopping.promise
  const prepared = []
  const prepare = connection.prepare
  connection.prepare = (input, record) => { prepared.push(record.id); return prepare(input, record) }
  first.win.close()
  const reopening = sessions.deviceAction(device())
  await assert.rejects(sessions.deviceAction(device()), /正在处理/)
  await sessions.deviceAction(device('other'))
  assert.deepEqual(prepared, ['other'])
  stopping.resolve()
  await reopening
  assert.deepEqual(prepared, ['other', 'one'])
  assert.notEqual(opened.get('one'), first)
  assert.equal(sessions.tabs().length, 2)
  await sessions.shutdown()
})

test('a failed stop cancels the waiting reopen but does not permanently lock the device', async () => {
  const { opened, sessions } = fixture()
  await sessions.deviceAction(device())
  const first = opened.get('one')
  const stopping = Promise.withResolvers()
  first.engine.stop = () => stopping.promise
  first.win.close()
  const reopening = sessions.deviceAction(device())
  await nextTurn()
  stopping.reject(Error('fixture stop timeout'))
  await assert.rejects(reopening, /关闭/)
  assert.deepEqual(sessions.tabs(), [])
  await sessions.deviceAction(device())
  assert.equal(sessions.tabs().length, 1)
  await sessions.shutdown()
})

test('reopening waits for an admitted login write after the old engine has already stopped', async () => {
  const { opened, sessions, calls, vault } = fixture()
  const saving = Promise.withResolvers()
  const started = Promise.withResolvers()
  vault.commit = () => { started.resolve(); return saving.promise }
  await sessions.deviceAction(device())
  const first = opened.get('one')
  const write = sessions.status({status:'connected'}, { c:first })
  await started.promise
  first.win.close()
  const reopen = sessions.deviceAction(device())
  await nextTurn()
  assert.ok(calls.includes('stop one'))
  assert.equal(opened.get('one'), first)
  saving.resolve(true)
  await Promise.all([reopen, write])
  assert.notEqual(opened.get('one'), first)
  await sessions.shutdown()
})

test('shutdown cancels a queued reopen, waits for the old stop and only flushes once', async () => {
  const { opened, sessions, connection, calls } = fixture()
  await sessions.deviceAction(device())
  const first = opened.get('one')
  const stopping = Promise.withResolvers()
  first.engine.stop = () => stopping.promise
  first.win.close()
  connection.prepare = () => assert.fail('cannot start a replacement during shutdown')
  const reopening = assert.rejects(sessions.deviceAction(device()), /正在关闭/)
  const closing = Promise.all([sessions.shutdown(), sessions.shutdown()])
  await nextTurn()
  assert.ok(!calls.includes('store flushed'))
  stopping.resolve()
  await Promise.all([reopening, closing])
  assert.equal(calls.filter(c => c === 'store flushed').length, 1)
})

test('a cancelled close keeps the draft window but releases a terminated gateway and ignores late callbacks', async () => {
  const { opened, sessions, calls } = fixture()
  await sessions.deviceAction(device())
  const first = opened.get('one')
  first.win.close = () => calls.push('retained')
  first.engine.finish(false)
  await nextTurn()
  assert.ok(calls.includes('retained'))
  assert.ok(!first.win.isDestroyed())
  assert.deepEqual(sessions.tabs(), [])
  await sessions.deviceAction(device())
  const replacement = opened.get('one')
  assert.notEqual(replacement, first)
  await sessions.status({status:'failed'}, {c:first})
  await assert.rejects(sessions.setOptions(first, {zoom:'200'}), /已关闭/)
  first.win.destroy()
  assert.deepEqual(sessions.tabs(), [replacement.active])
  assert.equal(replacement.active.status, 'connecting')
  assert.equal(calls.filter(c => c === 'stop one').length, 1)
  await sessions.shutdown()
})

test('closing during window creation never registers an already closed session', async () => {
  const { sessions, windows, calls } = fixture()
  const open = windows.open
  windows.open = async (...args) => {
    const entry = await open(...args)
    entry.win.close()
    return entry
  }
  await assert.rejects(sessions.deviceAction(device()), /已关闭/)
  assert.deepEqual(sessions.tabs(), [])
  assert.equal(calls.filter(x => x === 'stop one').length, 1)
  await sessions.shutdown()
})

test('delete after close waits for the previous owner and reserves the device through quit', async () => {
  const { sessions, store, vault, calls, devices, opened } = fixture()
  const opening = sessions.deviceAction(device())
  await assert.rejects(devices.edit('one', 'forget'), /正在处理/)
  await opening
  await assert.rejects(devices.edit('one', 'forget'), /请先关闭/)
  const stopping = Promise.withResolvers()
  const first = opened.get('one')
  first.engine.stop = () => stopping.promise
  vault.forget = async id => calls.push('forgot ' + id)
  first.win.close()
  const remove = devices.edit('one', 'forget')
  await assert.rejects(sessions.deviceAction(device()), /正在处理/)
  await assert.rejects(devices.edit('one', 'forget'), /正在处理/)
  const quit = sessions.shutdown()
  await nextTurn()
  assert.ok(!calls.includes('forgot one'))
  assert.equal(store.value.recent.length, 1)
  stopping.resolve()
  await Promise.all([remove, quit])
  assert.deepEqual(store.value.recent, [])
  assert.deepEqual(calls.slice(-3), ['forgot one', 'store flushed', 'vault flushed'])
})

test('a failed stop leaves an immediately queued deletion untouched and retryable', async () => {
  const { sessions, store, vault, devices, opened } = fixture()
  await sessions.deviceAction(device())
  const first = opened.get('one')
  first.engine.stop = async () => { throw Error('fixture timeout') }
  vault.forget = () => assert.fail('cleared before stop succeeded')
  first.win.close()
  await assert.rejects(devices.edit('one', 'forget'), /未能正常关闭/)
  assert.equal(store.value.recent.length, 1)
  vault.forget = async () => {}
  await devices.edit('one', 'forget')
  assert.deepEqual(store.value.recent, [])
  await sessions.shutdown()
})

test('quit drains both stages of a deletion and prevents concurrent changes to that device', async () => {
  const { sessions, store, vault, calls, devices } = fixture()
  store.value.recent = [device()]
  const clearing = Promise.withResolvers()
  const writing = Promise.withResolvers()
  vault.forget = () => clearing.promise
  vault.flush = () => { calls.push('vault flushed'); return clearing.promise }
  const change = store.change.bind(store)
  store.change = async fn => { await writing.promise; await change(fn); calls.push('deleted') }
  const remove = devices.edit('one', 'forget')
  assert.ok(sessions.busy('one'))
  assert.equal(sessions.occupied(), false, 'deletion alone must not hide the last window')
  await assert.rejects(sessions.deviceAction(device()), /正在处理/)
  await assert.rejects(sessions.deviceAction(device(), () => assert.fail('saved during deletion')), /正在处理/)
  await assert.rejects(devices.edit('one', 'forget'), /正在处理/)
  devices.close()
  const done = sessions.shutdown()
  clearing.resolve()
  await nextTurn()
  assert.ok(!calls.includes('store flushed'))
  await assert.rejects(devices.settings({ autoPing:true }), /正在关闭/)
  writing.resolve()
  await Promise.all([remove, done])
  assert.deepEqual(store.value.recent, [])
  assert.ok(calls.indexOf('deleted') < calls.indexOf('store flushed'))
})

test('a failed profile deletion refreshes the home window after the password was removed', async () => {
  const { sessions, store, vault, devices, snapshots } = fixture()
  store.value.recent = [device()]
  vault.has = () => true
  vault.forget = async () => { vault.has = () => false }
  store.change = async () => { throw Error('write failed') }
  await assert.rejects(devices.edit('one', 'forget'), /已清除密码.*未能删除/)
  assert.equal(snapshots.at(-1).recent[0].passwordSaved, false)
  assert.equal(sessions.busy('one'), false)
  await sessions.shutdown()
})

test('quit cancels window loading and waits for transfer cleanup before flushing', async () => {
  const { sessions, calls, windows } = fixture()
  const loading = Promise.withResolvers()
  const copying = Promise.withResolvers()
  windows.show = (_, signal) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once:true })
    loading.resolve()
  })
  windows.stopTransfers = () => copying.promise
  const request = assert.rejects(sessions.deviceAction(device()), /正在关闭/)
  await loading.promise
  const quit = sessions.shutdown()
  await request
  await nextTurn()
  assert.ok(calls.includes('stop one'))
  assert.ok(!calls.includes('store flushed'))
  copying.resolve()
  await quit
  assert.deepEqual(calls.slice(-2), ['store flushed', 'vault flushed'])
})

test('a transport retry and a delayed display do not reset history or request a secondary close', async () => {
  const { sessions, opened, calls, store } = fixture()
  const { sessionPhase } = require('../../../contracts/viewer.ts')
  await sessions.deviceAction(device())
  const c = opened.get('one')
  let records = 0
  const change = store.change.bind(store)
  store.change = patch => { records++; return change(patch) }
  async function report(status, mode, connected, error = null) {
    const phase = sessionPhase({ status, mode, connected, pending:false, error })
    await sessions.status({ status:phase, detail:error }, { c })
  }
  await report('connected', 'desktop', true)
  await report('reconnecting', 'desktop', false, 'retrying')
  assert.equal(c.active.status, 'reconnecting')
  await report('connected', 'desktop', false, 'retrying')
  await report('connected', 'desktop', true)
  assert.equal(records, 1)
  assert.ok(!calls.includes('close secondary one'))
  await report('connected', 'picker', false)
  assert.equal(c.active.status, 'waiting')
  assert.equal(calls.filter(c => c === 'close secondary one').length, 1)
  await report('connected', 'desktop', true)
  assert.equal(records, 2)
  assert.equal(calls.filter(c => c === 'commit').length, 1)
  await report('failed', 'desktop', false, 'stopped')
  assert.equal(calls.filter(c => c === 'close secondary one').length, 2)
  await sessions.shutdown()
})

test('a failed delete unlocks the device and an in-flight settings write delays both flushes', async () => {
  const { sessions, devices, calls, vault, store } = fixture()
  store.value.recent = [device()]
  vault.forget = async () => { throw Error('fixture failure') }
  await assert.rejects(devices.edit('one','forget'), /fixture failure/)
  assert.ok(!sessions.busy('one'))
  const write = Promise.withResolvers()
  store.change = () => write.promise
  const saving = devices.settings({autoPing:true})
  const closing = sessions.shutdown()
  await nextTurn()
  assert.ok(!calls.some(c => c.endsWith('flushed')))
  await assert.rejects(devices.clearPasswords(), /正在关闭/)
  await assert.rejects(devices.forgetPassword('one'), /正在关闭/)
  write.resolve()
  await Promise.all([saving, closing])
  assert.deepEqual(calls, ['store flushed','vault flushed'])
})
