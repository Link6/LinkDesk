const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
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
  assert.equal(e.cookie,'fixture-only')
  await Promise.all([e.stop(),e.stop()])
  assert.equal(await e.closed,true)
  assert.equal(instance.inspect().stopped,1)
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
