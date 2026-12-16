const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { desktopFeatures, runtime, checkedModule } = require('../../electron/main/connection/runtime.cjs')
const { imageNames, publishPNG } = require('../../electron/main/files/transfer.ts')

test('runtime selects only shipped platforms and reserves the correct system buttons', () => {
  const mac = runtime('darwin','arm64')
  const pc = runtime('win32','x64')
  assert.equal(mac.library,'liblinkdesk_node.dylib')
  assert.ok(mac.caption.trafficLightPosition && !mac.caption.titleBarOverlay)
  assert.ok(!pc.caption.trafficLightPosition && pc.caption.titleBarOverlay)
  assert.notEqual(mac.triple,pc.triple)
  assert.equal(pc.library,'linkdesk_node.dll')
  assert.throws(() => runtime('darwin','x64'))
  assert.throws(() => runtime('linux','arm64'))
})

test('the menu, native fullscreen, local updater and ARD helper follow the host platform', () => {
  const mac = desktopFeatures('darwin')
  const pc = desktopFeatures('win32')
  assert.ok(mac.appMenu && mac.nativeFullScreen && !mac.windows && !mac.directoryUpdates)
  assert.ok(!pc.appMenu && !pc.nativeFullScreen && pc.windows && pc.directoryUpdates)
  for (const mode of ['vnc', 'rdp', 'ard', 'ard-high-performance']) {
    assert.equal(mac.modifierHelper(mode), false)
    assert.equal(pc.modifierHelper(mode), mode.startsWith('ard'))
  }
})

test('native module verification uses app resources and rejects a changed file', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'ld-runtime-'))
  t.after(() => fs.rm(root, {recursive:true,force:true}))
  const resources = path.join(root,'临时目录','LinkDesk.app','Contents','Resources')
  const file = path.join(resources,'native','linkdesk.node')
  const mac = runtime('darwin','arm64')
  await assert.rejects(checkedModule(mac,resources),/缺少/)
  await fs.mkdir(path.dirname(file),{recursive:true})
  const data = Buffer.from('fixture')
  await fs.writeFile(file,data)
  await assert.rejects(checkedModule(mac,resources),/校验/)
  const manifest = path.join(resources,'native','module.json')
  for (const malformed of ['null', '{"target":']) {
    await fs.writeFile(manifest, malformed)
    await assert.rejects(checkedModule(mac,resources),/校验/)
  }
  const info = { version:require('../../package.json').version,target:mac.triple,sha256:createHash('sha256').update(data).digest('hex') }
  await fs.writeFile(manifest,JSON.stringify(info))
  await assert.rejects(checkedModule(runtime('win32','x64'),resources),/校验/)
  assert.equal(await checkedModule(mac,resources), file)
  await fs.appendFile(file,'changed')
  await assert.rejects(checkedModule(mac,resources),/校验/)
})

test('Mac image exchange uses complementary names for Windows and preserves the Mac companion protocol', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'ld-images-'))
  t.after(() => fs.rm(root,{recursive:true,force:true}))
  const pc = imageNames('win32','ard')
  const mac = imageNames('darwin','rdp')
  assert.equal(mac.out,pc.incoming)
  assert.equal(mac.incoming,pc.out)
  assert.deepEqual(imageNames('darwin','ard-high-performance'),pc)
  await publishPNG(root,Buffer.from('sample'),null,mac.out)
  assert.deepEqual(await fs.readdir(root),[pc.incoming])
})
