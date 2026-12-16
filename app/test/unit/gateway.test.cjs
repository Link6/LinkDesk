const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createEngineAdapter } = require('../../electron/main/connection/engine.ts')
const { startGateway, cleanSessions } = require('../../electron/main/connection/gateway.cjs')

function sample() {
  return { mode:'vnc', host:'127.0.0.1', port:5900, password:'synthetic-input' }
}
function fake(origin = 'http://127.0.0.1:30303') {
  const done = Promise.withResolvers()
  let calls = 0, stopped = 0, input
  const api = {
    async start(target) {
      calls++
      assert.ok(path.isAbsolute(target.logo))
      assert.equal(target.password, 'synthetic-input')
      input = target
      return {
        origin, takeCookie:() => 'fixture-only', closed:() => done.promise,
        stop() { stopped++; done.resolve(true) }
      }
    }
  }
  return { api, done, inspect:() => ({calls,stopped,cleared:input?.password === ''}) }
}

test('start passes data directly to one native handle, then clears temporary JS fields', async () => {
  const instance = fake()
  const input = sample()
  const e = await startGateway(instance.api,input)
  assert.equal(input.password,'')
  assert.deepEqual(instance.inspect(),{calls:1, stopped:0, cleared:true})
  assert.equal(e.origin,'http://127.0.0.1:30303')
  assert.equal(Object.hasOwn(e, 'cookie'), false)
  assert.equal(e.takeCookie(),'fixture-only')
  assert.throws(() => e.takeCookie(), { code:'SESSION_CLOSED' })
  await Promise.all([e.stop(),e.stop()])
  assert.equal(await e.closed,true)
  assert.equal(instance.inspect().stopped,1)
})
test('stopping before window creation invalidates the unused handoff', async () => {
  const engine = await startGateway(fake().api, sample())
  const stopped = engine.stop()
  assert.throws(() => engine.takeCookie(), { code:'SESSION_CLOSED' })
  await stopped
})
test('invalid origin is stopped before use, with no endpoint or input in errors',async () => {
  const instance = fake('https://example.invalid')
  await assert.rejects(startGateway(instance.api,sample()),/内置会话启动失败/)
  assert.equal(instance.inspect().stopped,1)
  const input = sample()
  await assert.rejects(startGateway({start() { throw Error(input.password) }},input),
    e => e.message.includes('启动失败') && !e.message.includes('synthetic'))
  assert.equal(input.password,'')
})
test('a failed native task releases its waiter and cannot report success',async () => {
  const instance = fake()
  const e = await startGateway(instance.api,sample())
  instance.done.reject(Error('fixture'))
  assert.equal(await e.closed,false)
  await assert.rejects(e.stop(), /关闭/)
})
test('engine preparation observes shutdown before and after native verification', async () => {
  const control = new AbortController()
  let loads = 0
  const load = Promise.withResolvers()
  const prepare = createEngineAdapter(() => { loads++; return load.promise })
  const pending = prepare(control.signal)
  control.abort()
  load.resolve(fake().api)
  await assert.rejects(pending, { name:'AbortError' })
  await assert.rejects(prepare(control.signal), { name:'AbortError' })
  assert.equal(loads, 1)
})

test('cancelling before startup clears the input without creating an engine', async () => {
  const control = new AbortController()
  const instance = fake()
  const start = await createEngineAdapter(async () => instance.api)(control.signal)
  control.abort()
  const input = sample()
  await assert.rejects(start(input), { name:'AbortError' })
  assert.equal(input.password, '')
  assert.equal(instance.inspect().calls, 0)
})

test('a native start completing after cancellation is drained exactly once', async () => {
  const control = new AbortController()
  const instance = fake()
  const ready = Promise.withResolvers()
  const start = await createEngineAdapter(async () => ({
    async start(input) {
      const handle = await instance.api.start(input)
      await ready.promise
      return handle
    }
  }))(control.signal)
  const input = sample()
  const pending = start(input)
  assert.equal(input.password, '')
  control.abort()
  ready.resolve()
  await assert.rejects(pending, { name:'AbortError' })
  assert.deepEqual(instance.inspect(), { calls:1, stopped:1, cleared:true })
})

test('the adapter exposes a uniform error if rejecting an invalid handle also fails', async () => {
  const start = await createEngineAdapter(async () => ({
    async start() {
      return { origin:'', takeCookie:() => '', stop() { throw Error('internal details') } }
    }
  }))(new AbortController().signal)
  await assert.rejects(start(sample()), { code:'ENGINE_EXITED', message:'内置会话启动失败，请检查设备配置。' })
})

test('no new on-disk session directory when starting with a fresh profile',async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ld-clean-'))
  t.after(() => fs.rmdir(root))
  await cleanSessions(path.join(root,'sessions'))
  assert.deepEqual(await fs.readdir(root),[])
})
test('POSIX session directory permissions are private after restoring a profile', { skip:!process.getuid }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'linkdesk-permission-'))
  t.after(() => fs.rmdir(root))
  await fs.chmod(root, 0o755)
  await cleanSessions(root)
  assert.equal((await fs.stat(root)).mode & 0o777, 0o700)
})
