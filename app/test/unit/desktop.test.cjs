const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { copyExclusive, publishPNG } = require('../../electron/main/files/transfer.cjs')
const { route, magicPacket, connectTime } = require('../../electron/main/connection/network.cjs')
const { sessionRequestAllowed } = require('../../electron/main/connection/client.cjs')
const { startFixture } = require('../fixtures/vnc-fixture.cjs')

async function fixture(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'linkdesk-qa-'))
  t.after(() => fs.rm(folder, {recursive:true, force:true}))
  const file = path.join(folder, '文件.bin')
  await fs.writeFile(file, Buffer.alloc(512 * 1024, 8))
  return { file, folder }
}
test('shared folder preserves duplicate names and verifies progress', async t => {
  const { file, folder } = await fixture(t)
  const report = []
  const name = await copyExclusive(file, folder, new AbortController().signal, (...args) => report.push(args))
  assert.equal(name, '文件 (1).bin')
  assert.deepEqual(report.at(-1),[name,524288,524288])
  assert.deepEqual(await fs.readFile(path.join(folder,name)),await fs.readFile(file))
})
test('cancel after the first chunk removes only the partial copy', async t => {
  const {file, folder} = await fixture(t)
  const cancel = new AbortController()
  await assert.rejects(copyExclusive(file, folder, cancel.signal, () => cancel.abort()), {name:'AbortError'})
  assert.deepEqual(await fs.readdir(folder), ['文件.bin'])
  await assert.rejects(copyExclusive(folder, folder, cancel.signal, () => {}), /普通文件/)
})
test('publishing images asks before replacement', async t => {
  const {folder} = await fixture(t)
  const file = path.join(folder,'LinkDesk-Windows.png')
  await publishPNG(folder, Buffer.from('first'))
  assert.equal(await publishPNG(folder, Buffer.from('second'), () => false),false)
  assert.equal(await fs.readFile(file,'utf8'),'first')
  assert.equal(await publishPNG(folder, Buffer.from('second'), () => true),true)
  assert.equal(await fs.readFile(file,'utf8'),'second')
})
test('Wake packet includes the selected hardware address exactly sixteen times', () => {
  assert.equal(magicPacket('02-0A-00-10-CC-EE').toString('hex'),'ff'.repeat(6)+'020a0010ccee'.repeat(16))
  assert.throws(() => magicPacket('FF:FF:FF:FF:FF:FF'))
  assert.throws(() => magicPacket('incomplete'))
})
test('backup is opt-in, falls back once only if primary endpoint is unreachable', async () => {
  const input = { mode:'vnc',host:'mac.local',port:5900,password:'' }
  const profile = {backupHost:'studio.example',backupPort:5901}
  const failed = async () => {throw Error('offline')}
  assert.equal((await route(input,profile,{measure:failed})).device.host, input.host)
  profile.autoBackup = true
  assert.equal((await route(input,profile,{measure:async () => 1})).ms,1)
  assert.equal((await route(input,profile,{measure:failed})).device.port,5901)
  assert.equal((await route({...input,useBackup:true},profile,{measure:async () => 1})).device.host,profile.backupHost)
})
test('closing during a route probe never falls through to the backup address', async () => {
  const shutdown = new AbortController()
  const input = { mode:'vnc', host:'primary.example', port:5900 }
  const profile = { autoBackup:true, backupHost:'other.example' }
  const measure = async (_, signal) => {
    assert.equal(signal, shutdown.signal)
    shutdown.abort(Error('quit during probe'))
    throw Error('socket closed')
  }
  await assert.rejects(route(input, profile, { measure, signal:shutdown.signal }), /quit during probe/)
})
test('TCP timing measures only a selected local fixture', async t => {
  const server = await startFixture()
  t.after(() => server.close())
  assert.ok(await connectTime({host:'127.0.0.1', port:server.port}) >= 0)
})
test('viewer requests only reach their own embedded server including websocket connections', () => {
  const origin = 'http://127.0.0.1:40123'
  for (const url of [origin, origin+'/display/2',origin+'/assets/index.js','ws://127.0.0.1:40123/ws']) {
    assert.equal(sessionRequestAllowed(url,origin),true)
  }
  for (const url of ['http://127.0.0.1:40124/', 'ws://127.0.0.1:1888/ws',
    'https://example.invalid/', 'file:///local','bad url']) {
    assert.equal(sessionRequestAllowed(url,origin),false)
  }
})
