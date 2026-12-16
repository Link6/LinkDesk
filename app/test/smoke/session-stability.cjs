// Loaded only by sessions.cjs --stability [--cycles=N | --duration-ms=N].
const assert = require('node:assert/strict')
const { parseArgs } = require('node:util')

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    stability: { type:'boolean' }, package: { type:'boolean' }, local: { type:'boolean' },
    cycles: { type:'string' }, 'duration-ms': { type:'string' }
  }
})
const duration = values['duration-ms']
assert.ok(duration === undefined || values.cycles === undefined, 'Choose --cycles or --duration-ms')
const limit = Number(duration ?? values.cycles ?? 3)
assert.ok(Number.isSafeInteger(limit) && limit > 0, 'Expected a positive integer for cycles or duration-ms')

module.exports = async function stability({
  fixtures, windows, manualId, gatewayLink, gatewayClosures, run, snapshot, until, closeWindow, watchdog
}) {
  const [home, first, second] = windows
  const [target, peer] = fixtures
  for (const win of windows) win.hide()
  const ui = (win, code) => run(win, `(() => {
    const root = document.getElementById('desktop-tools').shadowRoot
    ${code}
  })()`)
  // Use the real viewer keyboard and verify delivery at the RFB end. No host
  // focus, physical keyboard or clipboard changes are needed.
  async function probe(win, fixture, key) {
    await ui(win, `root.querySelector('#keys [data-code=Key${key}]').click()`)
    await until(() => fixture.keys.length >= 2, 'input ' + key)
    const keysym = key.toLowerCase().charCodeAt(0)
    const received = fixture.keys.splice(0)
    assert.ok(received.length === 2 && received[0].down && !received[1].down &&
      received.every(event => event.keysym === keysym), 'unexpected key sequence for test input ' + key)
  }

  // Observe short transitions even between polls. Keep constant memory in long runs.
  await run(home, `(() => {
    const id = ${JSON.stringify(manualId)}
    window.peerLoss = null
    window.stopWatching = window.desktop.onDevices(({ sessions }) => {
      const status = sessions.find(s => s.id === id)?.status
      if (status !== 'connected') window.peerLoss ??= status ?? 'missing'
      if (sessions.some(s => s.id === 'fixture-0' && s.status === 'reconnecting')) window.retrySeen = true
    })
  })()`)
  async function atPhase(phase) {
    const { sessions } = await snapshot()
    assert.equal(sessions.length, 2)
    assert.equal(sessions.find(s => s.id === manualId)?.status, 'connected')
    return sessions.find(s => s.id === 'fixture-0')?.status === phase
  }

  const start = performance.now()
  let cycles = 0
  do {
    watchdog.refresh()
    assert.deepEqual(fixtures.map(f => f.active), [1, 1])
    // Transport loss must reattach automatically to the existing desktop.
    await run(home, 'window.retrySeen = false')
    gatewayLink.disconnect()
    await probe(second, peer, 'B')
    await until(() => run(home, 'window.retrySeen'), 'gateway reconnect reported')
    await until(() => atPhase('connected'), 'automatic gateway recovery')
    await probe(first, target, 'A')
    assert.deepEqual(fixtures.map(f => f.accepts), [cycles + 1, 1])

    // Losing the remote itself ends that desktop. Exercise the real Retry button.
    target.disconnect()
    await until(async () => !target.active && await atPhase('failed'), 'VNC loss')
    await probe(second, peer, 'B')
    await until(() => ui(first, "return !root.getElementById('retry').hidden"), 'retry available')
    await ui(first, "root.getElementById('retry').click()")
    await until(async () => target.active === 1 && await atPhase('connected'), 'VNC recovery')
    await probe(first, target, 'A')
    cycles++
    assert.equal(windows.length, 3)
    assert.equal(gatewayClosures.length, 2)
    assert.deepEqual(fixtures.map(f => f.accepts), [cycles + 1, 1])
    assert.equal(await run(home, 'window.peerLoss'), null)
    if (cycles % 25 === 0) console.log('Gateway and VNC recovery cycles:', cycles)
  } while (duration ? performance.now() - start < limit : cycles < limit)
  const elapsed = Math.round(performance.now() - start)

  await closeWindow(first)
  assert.deepEqual((await snapshot()).sessions.map(s => [s.id, s.status]), [[manualId, 'connected']])
  await probe(second, peer, 'B')
  assert.equal(await run(home, 'window.stopWatching(); window.peerLoss'), null)
  await closeWindow(second)
  await until(async () => home.isVisible() && !(await snapshot()).sessions.length, 'home after stability run')
  assert.deepEqual(await Promise.all(gatewayClosures), [true, true])
  await until(() => !gatewayLink.active, 'gateway connections drained')
  await until(() => fixtures.every(f => !f.active), 'both VNC connections drained')
  assert.deepEqual(fixtures.map(f => f.accepts), [cycles + 1, 1])
  assert.deepEqual((await snapshot()).recent.map(r => r.id).sort(), [manualId, 'fixture-0'])
  return `automatic gateway recovery, VNC retry, independent peer input and shutdown (${cycles} cycles in ${elapsed} ms)`
}
