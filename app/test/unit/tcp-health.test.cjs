const test = require('node:test')
const assert = require('node:assert/strict')
const { setImmediate: flush } = require('node:timers/promises')
const { createMonitor, summarize } = require('../../electron/main/connection/tcp-health.cjs')

const address = { host: 'Studio.example', port: 5900 }
const start = 1_000_000

// Only the clock and simulated measurements drive these tests. No sockets.
function monitorFixture(t, { measure = () => 12, ...options } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  const calls = [], updates = []
  const monitor = createMonitor({
    address, ...options,
    publish: snapshot => updates.push(snapshot),
    measure(target, signal) {
      calls.push({ target, signal, at: Date.now() })
      return measure(calls.length, signal)
    }
  })
  t.after(() => monitor.close())
  async function advance(ms) {
    t.mock.timers.tick(ms)
    await flush()
  }
  return { monitor, calls, updates, advance }
}

test('empty history, zero and exact delay bands', () => {
  assert.deepEqual(summarize([]), {
    ms: null, level: 'idle', at: 0, error: null,
    failures: 0, avg: null, jitter: null, min: null, max: null
  })
  for (const [ms, level] of [
    [0, 'good'], [59.9, 'good'], [60, 'fair'], [149.9, 'fair'], [150, 'slow'], [null, 'failed']
  ]) {
    const summary = summarize([{ ms, at: start }])
    assert.equal(summary.level, level)
    assert.equal(summary.ms, ms)
    assert.equal(summary.avg, ms)
    assert.equal(summary.jitter, null)
  }
})

test('failed handshakes interrupt jitter and never enter the duration statistics', () => {
  const samples = [20, 21, null, 100, 103, 99, null].map((ms, at) => ({
    ms, at, error: ms === null ? 'timeout' : null
  }))
  assert.deepEqual(summarize(samples), {
    ms: null, level: 'failed', at: 6, error: 'timeout',
    failures: 2, avg: 68.6, jitter: 2.7, min: 20, max: 103
  })
  assert.equal(summarize([{ms: 20}, {ms: null}, {ms: 100}]).jitter, null)
  const unavailable = summarize([{ms: null}, {ms: null}])
  for (const key of ['avg', 'min', 'max', 'jitter']) assert.equal(unavailable[key], null)
})

test('history rolls over at 20 attempts, counting failures and preserving previous snapshots', async t => {
  const { monitor } = monitorFixture(t, {
    measure(n) {
      if (n === 1) throw Object.assign(Error('connect timeout'), { code:'ETIMEDOUT' })
      if (n === 3) throw Object.assign(Error('connection refused'), { code:'ECONNREFUSED' })
      return n
    }
  })
  const original = await monitor.check()
  assert.equal(original.error, 'timeout')
  for (let i = 2; i <= 22; i++) await monitor.check()
  const state = monitor.snapshot()
  assert.equal(state.samples.length, 20)
  assert.deepEqual(state.samples[0], { at: start, ms: null, error: 'failed' })
  assert.equal(state.failures, 1)
  assert.equal(state.ms, 22)
  assert.equal(state.min, 4)
  assert.equal(state.max, 22)
  assert.equal(state.avg, 13)
  assert.equal(state.jitter, 1)
  assert.equal(state.error, null)
  assert.equal(original.samples.length, 1)
  assert.equal((await monitor.check()).failures, 0)
})

test('automatic readings begin only after connecting, repeat every 30 s and stop on disconnect', async t => {
  const { monitor, calls, advance } = monitorFixture(t)
  await advance(60000)
  assert.equal(calls.length, 0)
  monitor.configure(true, true)
  await advance(0)
  assert.deepEqual(calls.map(c => c.at), [start + 60000])
  await advance(29999)
  assert.equal(calls.length, 1)
  await advance(1)
  await advance(30000)
  assert.deepEqual(calls.map(c => c.at), [start + 60000, start + 90000, start + 120000])
  monitor.configure(false, true)
  await advance(65000)
  assert.equal(calls.length, 3)
  monitor.configure(true, true)
  await advance(0)
  assert.equal(calls.length, 4)
})

test('main window, secondary display and automatic checks share one in-flight operation', async t => {
  const pending = Promise.withResolvers()
  const { monitor, calls, updates, advance } = monitorFixture(t, {
    address: { ...address, name: 'Studio' }, backup: true, measure: () => pending.promise
  })
  monitor.configure(true, true)
  const first = monitor.check()
  assert.equal(monitor.check(), first)
  assert.equal(monitor.snapshot().checking, true)
  await advance(0)
  await advance(60000)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].target, address)
  assert.equal(monitor.check(), first)
  pending.resolve(75)
  const result = await first
  assert.equal(result.backup, true)
  assert.equal(result.ms, 75)
  assert.equal(result.at, start + 60000)
  assert.deepEqual(updates.map(u => u.checking), [true, false])
  await advance(29999)
  assert.equal(calls.length, 1)
  await advance(1)
  assert.equal(calls.length, 2)
})

test('reuse a route handshake until 30 seconds old, including a zero millisecond result', async t => {
  const { monitor, calls, advance } = monitorFixture(t, { initial: { ms:0, at:start - 8000 } })
  assert.equal(monitor.matches({ host:'studio.EXAMPLE', port:5900 }), true)
  assert.equal(monitor.matches({ host:'studio.EXAMPLE', port:5901 }), false)
  assert.equal(monitor.matches({ host:'other.example', port:5900 }), false)
  monitor.configure(true, true)
  await advance(21999)
  assert.equal(calls.length, 0)
  assert.equal(monitor.snapshot().ms, 0)
  await advance(1)
  assert.equal(calls.length, 1)
  assert.deepEqual(monitor.snapshot().samples.map(s => s.ms), [0, 12])
})

test('manual checks still work before connection or with automatic sampling disabled', async t => {
  const { monitor, calls, advance } = monitorFixture(t, { auto:false })
  assert.equal((await monitor.check()).ms, 12)
  monitor.configure(true, false)
  await advance(90000)
  assert.equal(calls.length, 1)
  assert.equal((await monitor.check()).auto, false)
  await advance(8000)
  monitor.configure(true, true)
  await advance(21999)
  assert.equal(calls.length, 2)
  await advance(1)
  assert.equal(calls.length, 3)
  monitor.configure(true, false)
  await advance(90000)
  assert.equal(calls.length, 3)
})

test('disabling or disconnecting aborts the old reading, even when it resolves after a replacement', async t => {
  const old = Promise.withResolvers()
  const next = Promise.withResolvers()
  const { monitor, calls, updates, advance } = monitorFixture(t, {
    measure: n => n === 1 ? old.promise : n === 2 ? next.promise : 8
  })
  monitor.configure(true, true)
  const first = monitor.check()
  await advance(0)
  monitor.configure(true, false)
  assert.equal(calls[0].signal.aborted, true)
  const second = monitor.check()
  await advance(0)
  monitor.configure(false, false)
  assert.equal(calls[1].signal.aborted, true)
  await monitor.check()
  const count = updates.length
  next.reject(Error('late error'))
  old.resolve(500)
  await Promise.all([first, second])
  assert.deepEqual(monitor.snapshot().samples, [{ at:start, ms:8, error:null }])
  assert.equal(updates.length, count)
})

test('closing aborts the reading and prevents late writes, publications and future checks', async t => {
  const pending = Promise.withResolvers()
  const { monitor, calls, updates, advance } = monitorFixture(t, { measure: () => pending.promise })
  monitor.configure(true, true)
  const reading = monitor.check()
  await advance(0)
  monitor.close()
  assert.equal(calls[0].signal.aborted, true)
  assert.equal(monitor.snapshot().checking, false)
  const before = updates.length
  pending.resolve(80)
  await reading
  monitor.configure(true, true)
  await monitor.check()
  await advance(60000)
  assert.equal(calls.length, 1)
  assert.equal(updates.length, before)
  assert.deepEqual(monitor.snapshot().samples, [])
})

test('closing before a scheduled or queued check leaves the network untouched', async t => {
  const { monitor, calls, advance } = monitorFixture(t, { initial: { at:start, ms:7 } })
  monitor.configure(true, true)
  monitor.close()
  await advance(30000)
  const measure = t.mock.fn(() => 5)
  const other = createMonitor({address, publish: () => {}, measure})
  const pending = other.check()
  other.close()
  await pending
  assert.equal(calls.length, 0)
  assert.equal(measure.mock.callCount(), 0)
  assert.deepEqual(other.snapshot().samples, [])
})
