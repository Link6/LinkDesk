const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const {randomBytes} = require('node:crypto')
const { openVault, scope } = require('../../electron/main/storage/vault.cjs')
const { cleanSessions } = require('../../electron/main/connection/gateway.cjs')

const device = { id:'A', host:'studio.local', port:5900, username:'Owner', mode:'ard' }
const other = { ...device, id:'B', username:'Work' }
// Deterministic API shape with opaque, in-memory test handles. Windows DPAPI
// itself is exercised separately in the Electron integration and restart tests.
function backend() {
  const values = new Map()
  return {
    isAsyncEncryptionAvailable:async () => true,
    async encryptStringAsync(text) {
      const id = randomBytes(24)
      values.set(id.toString('hex'),text)
      return id
    },
    async decryptStringAsync(bytes) {
      const result = values.get(bytes.toString('hex'))
      if (!result) throw Error('invalid test record')
      return { result, shouldReEncrypt:false }
    }
  }
}
async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'linkdesk-test-'))
  t.after(() => fs.rm(dir,{recursive:true,force:true}))
  const crypto = backend()
  const vault = await openVault(dir,crypto,'win32')
  async function stage(record) { return vault.seal(record,randomBytes(16).toString('hex'),vault.begin(record)) }
  return {dir,vault,crypto,stage}
}

test('local identity includes record, host, port, exact username and remote protocol', () => {
  assert.equal(scope(device),scope({...device, host:'STUDIO.local',name:'Alias'}))
  for (const patch of [{id:'B'},{host:'other'},{port:5901},{username:'owner'},{mode:'ard-high-performance'}]) {
    assert.notEqual(scope(device),scope({...device,...patch}))
  }
})
test('flush waits for the pending read without retaining its result', async t => {
  const {vault,crypto,stage} = await setup(t)
  await vault.commit(await stage(device), device)
  const read = crypto.decryptStringAsync
  const gate = Promise.withResolvers()
  const entered = Promise.withResolvers()
  crypto.decryptStringAsync = async bytes => {
    entered.resolve()
    await gate.promise
    return read(bytes)
  }
  const result = vault.read(device, vault.begin(device))
  let flushed = false
  const barrier = vault.flush().then(value => { flushed = true; return value })
  await entered.promise
  assert.equal(flushed, false)
  gate.resolve()
  assert.equal(typeof (await result).password, 'string')
  assert.equal(await barrier, undefined)
})
test('Mac startup defers Keychain access and fails closed when access is denied', async t => {
  const {dir, crypto, vault, stage} = await setup(t)
  await vault.commit(await stage(device), device)
  let checks = 0
  const mac = await openVault(dir, {
    ...crypto,
    async isAsyncEncryptionAvailable() { checks++; return false }
  }, 'darwin')
  await mac.prune([device])
  assert.equal(checks, 0)
  const ticket = mac.begin(device)
  await Promise.all([
    assert.rejects(mac.read(device, ticket), /不可用/),
    assert.rejects(mac.seal(device, 'test', ticket), /不可用/)
  ])
  assert.equal(checks, 1)
  assert.equal(mac.available, false)
  assert.throws(() => mac.begin(device), /不可用/)
  assert.ok(mac.has(device))
})
test('Mac Keychain provider roundtrip, identity binding and unavailable storage', async t => {
  const {dir,crypto} = await setup(t)
  const password = randomBytes(24).toString('hex')
  const mac = await openVault(dir,crypto,'darwin')
  assert.equal(mac.available,true)
  const pending = await mac.seal(device,password,mac.begin(device))
  assert.equal(await mac.commit(pending,device),true)
  assert.ok(!(await fs.readFile(path.join(dir,pending.name))).includes(password))
  const again = await openVault(dir,crypto,'darwin')
  assert.ok((await again.read(device,again.begin(device))).password === password)
  assert.ok(!again.has({...device,username:other.username}))
  const blocked = await openVault(dir,{isAsyncEncryptionAvailable:async()=>false},'darwin')
  assert.equal(blocked.available,false)
  assert.throws(() => blocked.begin(device), /不可用/)
  assert.ok(blocked.has(device))
  await again.forget(device.id)
  assert.deepEqual(await fs.readdir(dir),[])
})
test('no fallback on unsupported platform, unavailable key or provider failure', async t => {
  const {dir,crypto} = await setup(t)
  for (const [api,platform] of [[crypto,'linux'],[{},'win32'],[{isAsyncEncryptionAvailable:async()=>false},'win32']]) {
    const v = await openVault(dir,api,platform)
    assert.equal(v.available,false)
    assert.throws(()=>v.begin(device),/不可用/)
  }
  const v = await openVault(dir,{...crypto,encryptStringAsync:async ()=>{throw Error('provider details')}},'win32')
  await assert.rejects(v.seal(device,'test',v.begin(device)),error => /不可用/.test(error.message) && !error.message.includes('provider'))
  assert.deepEqual(await fs.readdir(dir),[])
})
test('a draft never overwrites an existing credential until commit after login',async t=>{
  const {dir,stage,vault} = await setup(t)
  const a = await stage(device)
  assert.deepEqual(await fs.readdir(dir),[])
  await vault.commit(a,device)
  const before = await fs.readFile(path.join(dir,a.name))
  const replacement = await stage(device)
  assert.equal(await vault.commit(replacement,other),false)
  assert.ok(before.equals(await fs.readFile(path.join(dir,a.name))))
  assert.equal(await vault.commit(replacement,device),true)
  assert.ok(!before.equals(await fs.readFile(path.join(dir,a.name))))
  assert.equal((await fs.readdir(dir)).length,1)
})
test('clear or forget invalidates all outstanding tickets including a late write',async t=>{
  const {vault,stage,dir} = await setup(t)
  const one = await stage(device)
  const two = await stage(other)
  await vault.forget(device.id)
  assert.equal(await vault.commit(one,device),false)
  assert.equal(await vault.commit(two,other),true)
  const late = await stage(device)
  await Promise.all([vault.commit(late,device),vault.clear()])
  assert.equal(await vault.commit(two,other),false)
  assert.deepEqual(await fs.readdir(dir),[])
})
test('copied or damaged ciphertext cannot be used for another account', async t=>{
  const {dir,stage,vault} = await setup(t)
  const a = await stage(device), b = await stage(other)
  await vault.commit(a,device)
  await vault.commit(b,other)
  await fs.copyFile(path.join(dir,a.name),path.join(dir,b.name))
  await assert.rejects(vault.read(other,vault.begin(other)),/不可用/)
  await fs.writeFile(path.join(dir,a.name),'malformed')
  await assert.rejects(vault.read(device,vault.begin(device)),/不可用/)
})
test('eviction prunes only LinkDesk entries, leaving pinned records',async t=>{
  const {stage,vault,dir} = await setup(t)
  await vault.commit(await stage(device),device)
  await vault.commit(await stage(other),other)
  await fs.writeFile(path.join(dir,'unrelated.bin'),'unchanged')
  await vault.prune([device])
  assert.ok(vault.has(device) && !vault.has(other))
  await vault.clear()
  assert.deepEqual(await fs.readdir(dir),['unrelated.bin'])
})
test('startup cleanup removes stale gateway inputs only in the managed scratch folder',async t=>{
  const {dir} = await setup(t)
  const tmp = await fs.mkdtemp(path.join(dir,'linkdesk-session-'))
  await fs.writeFile(path.join(tmp,'master'),'dummy')
  await fs.writeFile(path.join(tmp,'session.toml'),'dummy')
  await fs.writeFile(path.join(dir,'master'),'untouched')
  await cleanSessions(dir)
  assert.deepEqual(await fs.readdir(dir),['master'])
})
