const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { generateKeyPairSync } = require('node:crypto')
const { updater, setupName, verifyManifest, isNewer } = require('../../electron/main/updates/updates.cjs')
const { signUpdate } = require('../../scripts/sign-update.cjs')

const keys = generateKeyPairSync('ed25519')
const packageData = Buffer.alloc(1024 * 1024 + 123, 42)

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'linkdesk-update-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const folder = path.join(root, 'source')
  await fs.mkdir(folder)
  const setup = path.join(folder, setupName('1.10.0'))
  await fs.writeFile(setup, packageData)
  const manifest = signUpdate(setup, '1.10.0', keys)
  const launches = []
  const services = {
    version: '1.9.0', key: () => keys.publicKey, select: () => folder,
    confirm: () => false, launch: file => { launches.push(file) }
  }
  return { root, folder, services, launches, manifest, setup, instance: updater(null, root, services) }
}

test('semantic update order and installer filenames reject downgrades or malformed input', () => {
  assert.equal(isNewer('1.10.0', '1.9.99'), true)
  assert.equal(isNewer('1.10.0', '2.0.0'), false)
  assert.equal(isNewer('1.10.0', '1.10.0'), false)
  for (const invalid of ['latest', '1.2', '1.2.3-beta', '001.2.3', '../x', '1.2.3\n']) {
    assert.throws(() => setupName(invalid))
  }
})

test('missing or unreadable folder settings leave the updater ready to select again', async t => {
  const { root, instance, launches } = await fixture(t)
  const settings = path.join(root, 'update-folder.json')
  for (const raw of ['null', '{}', '{"folder":']) {
    await fs.writeFile(settings, raw)
    assert.deepEqual(await instance.check(false), { message: '请先选择更新目录。' })
    await assert.rejects(instance.install(), /先检查更新/)
  }
  await fs.writeFile(settings, '{"folder":true}')
  await assert.rejects(instance.check(false), /更新目录无效/)
  assert.equal((await instance.check(true)).available, '1.10.0')
  assert.deepEqual(launches, [])
})

test('a selected signed folder can be reused but installation always requires explicit consent', async t => {
  const { instance, services, launches, root, setup } = await fixture(t)
  assert.equal((await instance.check(false)).available, undefined)
  assert.equal((await instance.check(true)).available, '1.10.0')
  await instance.install()
  assert.deepEqual(launches, [])
  services.select = () => { throw Error('unexpected folder picker') }
  services.confirm = () => true
  const reopened = updater(null, root, services)
  await assert.rejects(reopened.install())
  assert.equal((await reopened.check(false)).available, '1.10.0')
  assert.equal((await reopened.install()).launched, true)
  assert.equal(launches.length, 1)
  assert.notEqual(launches[0], setup)
  assert.deepEqual(await fs.readFile(launches[0]), packageData)
  await assert.rejects(reopened.install())
  services.version = '2.0.0'
  assert.equal((await reopened.check(false)).available, undefined)
  await assert.rejects(reopened.install())
})

test('tampered manifests and untrusted release keys are refused', async t => {
  const { instance, manifest, launches, setup } = await fixture(t)
  const raw = await fs.readFile(manifest, 'utf8')
  const data = verifyManifest(raw, keys.publicKey)
  assert.throws(() => verifyManifest(raw, generateKeyPairSync('ed25519').publicKey))
  for (const patch of [{ sha256: '0'.repeat(64) }, { file: '../x.exe' }, { size: 20 },
    { signature: data.signature.slice(2) }, { command: 'anything' }]) {
    await fs.writeFile(manifest, JSON.stringify({ ...data, ...patch }))
    await assert.rejects(instance.check(true))
  }
  assert.throws(() => signUpdate(setup, '1.10.0', { ...keys, publicKey: generateKeyPairSync('ed25519').publicKey }))
  assert.deepEqual(launches, [])
})

test('same-size installer replacement between verification and confirmation is rejected', async t => {
  const { instance, setup, services, launches } = await fixture(t)
  await instance.check(true)
  services.confirm = async () => {
    await fs.writeFile(setup, Buffer.alloc(packageData.length, 99))
    return true
  }
  await assert.rejects(instance.install(), /校验失败/)
  await assert.rejects(instance.check(true), /校验失败/)
  assert.deepEqual(launches, [])
})

test('a new signed manifest requires another check before installation', async t => {
  const { instance, setup, services, launches } = await fixture(t)
  await instance.check(true)
  services.confirm = () => true
  await fs.writeFile(setup, 'different release')
  signUpdate(setup, '1.10.0', keys)
  await assert.rejects(instance.install(), /清单已更改/)
  assert.deepEqual(launches, [])
})
