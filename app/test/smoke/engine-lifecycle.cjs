// Run under Electron's Node host. A fresh supervisor per sample keeps a
// previous module load or child allocation out of the next memory baseline.
const assert = require('node:assert/strict')
const { fork } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const { loadModule, nativeDirectory, runtime } = require('../../electron/main/connection/runtime.cjs')
const { startGateway } = require('../../electron/main/connection/gateway.cjs')

const target = runtime(process.platform, process.arch)
const now = () => performance.now()
const rss = () => process.memoryUsage.rss()
const faultCode = 23
const rounds = 5
const statusChecks = 100
let phase = 'native module check'

// Only one outstanding request per fixture. Never pass real device details,
// cookies, application arguments or the parent's environment to a worker.
function fixture(role) {
  const child = fork(__filename, [role], {
    execArgv: [],
    env: { ELECTRON_RUN_AS_NODE: '1', RUST_LOG: 'off' },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  })
  let pending
  child.on('message', reply => {
    pending.resolve(reply)
    pending = null
  })
  const exited = once(child, 'exit').then(([code]) => {
    pending?.reject(Error('fixture exited before reply'))
    return code
  })
  function request(command) {
    assert.ok(!pending)
    pending = Promise.withResolvers()
    child.send(command)
    return pending.promise
  }
  return { request, exited, fail: () => child.send('fail') }
}

const parentGone = () => process.exit(1)
function finish(reply) {
  // Normal shutdown must release the event loop without a forced exit.
  process.send(reply, () => {
    process.off('disconnect', parentGone)
    process.disconnect()
  })
}

async function embedded(native, port) {
  const gateway = await startGateway(native, { mode: 'vnc', host: '127.0.0.1', port, password: '' })
  let active = true
  gateway.closed.then(() => { active = false })
  async function request(command) {
    switch (command) {
      case 'active': return active
      case 'rss': return rss()
      case 'stop':
        await gateway.stop()
        return gateway.closed
      default: throw Error('unexpected operation')
    }
  }
  return { origin: gateway.origin, request }
}

async function isolated(port) {
  const worker = fixture('gateway')
  return { ...worker, origin: await worker.request(port) }
}

async function serveGateway(port) {
  const session = await embedded(await loadModule(target), port)
  process.on('message', async command => {
    if (command === 'fail') process.exit(faultCode)
    const reply = await session.request(command)
    if (command === 'stop') finish(reply)
    else process.send(reply)
  })
  process.send(session.origin)
}

// A fresh connection on every check avoids reusing a pooled connection after
// shutdown. An HTTP error, timeout or unexpected reply never counts as closed.
async function listening(origin) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/)
  const req = http.get(origin, { agent: false, signal: AbortSignal.timeout(3000) })
  try {
    const [response] = await once(req, 'response')
    response.resume()
    await once(response, 'end')
    assert.equal(response.statusCode, 200)
    return true
  } catch (error) {
    if (error.code === 'ECONNREFUSED') return false
    throw error
  }
}

async function measure({ mode, count, fault }) {
  // Reserve a loopback destination and reject any attempt to dial it. Only the
  // gateway's own HTTP listener should receive traffic during this benchmark.
  let dials = 0
  const trap = net.createServer(socket => { dials++; socket.destroy() })
  trap.listen(0, '127.0.0.1')
  await once(trap, 'listening')
  const { port } = trap.address()
  const baseline = rss()
  const started = now()
  const native = mode === 'embedded' ? await loadModule(target) : null
  const sessions = await Promise.all(Array.from({ length: count }, () =>
    native ? embedded(native, port) : isolated(port)))
  const readyMs = now() - started
  assert.equal(new Set(sessions.map(s => s.origin)).size, count)
  for (const session of sessions) assert.equal(await listening(session.origin), true)

  if (fault) {
    const first = sessions.shift()
    first.fail()
    assert.equal(await first.exited, faultCode)
    assert.equal(await listening(first.origin), false)
    assert.equal(await listening(sessions[0].origin), true)
  }

  const workers = native ? [] : await Promise.all(sessions.map(s => s.request('rss')))
  const resident = workers.reduce((total, bytes) => total + bytes, rss())
  const checking = now()
  for (let i = 0; i < statusChecks; i++) {
    assert.equal(await sessions[i % sessions.length].request('active'), true)
  }
  const statusUs = (now() - checking) * 1000 / statusChecks
  const stopping = now()
  const closed = await Promise.all(sessions.map(s => s.request('stop')))
  const closedMs = now() - stopping
  if (!native) {
    const codes = await Promise.all(sessions.map(s => s.exited))
    assert.ok(codes.every(code => code === 0))
  }
  const stoppedMs = now() - stopping
  assert.ok(closed.every(value => value === true))
  for (const session of sessions) assert.equal(await listening(session.origin), false)
  trap.close()
  await once(trap, 'close')
  assert.equal(dials, 0)
  return { readyMs, statusUs, closedMs, stoppedMs, rssMiB: resident / 2 ** 20, addedMiB: (resident - baseline) / 2 ** 20 }
}

async function sample(options) {
  phase = options.fault ? 'fault isolation' : options.mode + ' x ' + options.count
  const supervisor = fixture('supervisor')
  const result = await supervisor.request(options)
  assert.equal(await supervisor.exited, 0)
  return result
}

async function benchmark() {
  const receipt = () => JSON.parse(fs.readFileSync(path.join(nativeDirectory(target), 'module.json'), 'utf8'))
  const build = receipt()
  const cases = [1, 2].flatMap(count => ['embedded', 'fork'].map(mode => ({ mode, count, samples: [] })))
  for (let round = 0; round < rounds; round++) {
    for (const item of round % 2 ? [...cases].reverse() : cases) {
      item.samples.push(await sample({ mode: item.mode, count: item.count }))
    }
  }
  await sample({ mode: 'fork', count: 2, fault: true })
  phase = 'native build consistency'
  assert.deepEqual(receipt(), build)
  const medians = cases.map(({ mode, count, samples }) => {
    const result = { mode, count }
    for (const key of Object.keys(samples[0])) {
      const ordered = samples.map(row => row[key]).sort((a, b) => a - b)
      result[key] = Number(ordered[Math.floor(rounds / 2)].toFixed(3))
    }
    return result
  })
  console.log(JSON.stringify({
    electron: process.versions.electron, platform: target.triple, module: build.sha256.slice(0, 12),
    rounds, statusChecks, faultIsolated: true, medians
  }, null, 2))
}

async function main() {
  if (!process.send) return benchmark()
  // A supervisor failure must not leave its own test workers running.
  process.once('disconnect', parentGone)
  setTimeout(() => process.exit(2), 20000).unref()
  const [input] = await once(process, 'message')
  if (process.argv[2] === 'gateway') return serveGateway(input)
  const result = await measure(input)
  finish(result)
}

main().catch(() => {
  if (!process.send) console.error('Engine lifecycle benchmark failed during ' + phase)
  process.exit(1)
})
