const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { selectRelease, checkGitHub, download } = require('../../electron/main/updates/github.ts')
const { manageUpdates } = require('../../electron/main/updates/manager.ts')
const { replaceBundle } = require('../../electron/main/updates/install.ts')

const bytes = Buffer.from('fixture package')
const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const assets = ['Setup-x64.exe', 'Windows-x64.zip', 'macOS-arm64-preview.dmg', 'macOS-arm64-preview.zip'].map(name => ({
  name:'LinkDesk-v1.10.0-' + name, size:bytes.length, digest, state:'uploaded',
  browser_download_url:'https://example.org/ignored'
}))
const release = { tag_name:'v1.10.0', draft:false, prerelease:false, assets }
const select = data => selectRelease(data, '1.9.0', 'win32')
async function scratch(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'linkdesk-github-'))
  t.after(() => fs.rm(dir, { recursive:true, force:true }))
  return dir
}

test('only a newer stable GitHub tag with a unique matching installer is accepted', async () => {
  assert.equal(select(release).file, assets[0].name)
  assert.equal(selectRelease(release, '1.9.0', 'darwin').file, assets[3].name)
  for (const current of ['1.10.0', '2.0.0']) assert.equal(selectRelease(release, current, 'darwin'), null)
  for (const patch of [{ draft:true }, { prerelease:true }, { tag_name:'v1.10.1-beta' }, { tag_name:'2.0.0' },
    { assets:[] }, { assets:[...assets, assets[0]] }]) assert.throws(() => select({ ...release, ...patch }))
  for (const patch of [{ digest:null }, { size:0 }, { size:2 ** 31 }, { state:'new' }, { name:'../setup.exe' }]) {
    assert.throws(() => select({ ...release, assets:[{ ...assets[0], ...patch }] }))
  }
  const result = await checkGitHub('1.8.0', 'darwin', async url => {
    assert.equal(url, 'https://api.github.com/repos/Link6/LinkDesk/releases/latest')
    return Response.json(release)
  })
  assert.equal(result.file, assets[3].name)
  for (const status of [403, 404, 429, 500]) {
    await assert.rejects(checkGitHub('1.8.0', 'win32', async () => new Response(null, { status })), /GitHub/)
  }
})

test('verified GitHub bytes are installed once after consent and staging is removed', async t => {
  const dir = await scratch(t)
  const urls = [], progress = []
  const cdn = 'https://release-assets.githubusercontent.com/asset'
  let accepted = false, installs = 0
  const manager = manageUpdates(dir, {
    local:null, latest:async () => select(release), confirm:async () => accepted,
    download:(item, file) => download(item, file, p => progress.push(p), async (url, options) => {
      assert.equal(options.redirect, 'manual')
      urls.push(url)
      return url === cdn ? new Response(bytes) : Response.redirect(cdn)
    }),
    async install(file, version) {
      assert.equal(version, '1.10.0')
      assert.deepEqual(await fs.readFile(file), bytes)
      installs++
      return 'ok'
    }
  })
  await assert.rejects(manager.check('choose'), /目录/)
  assert.equal((await manager.automatic()).available, '1.10.0')
  assert.equal((await manager.install()).launched, undefined)
  assert.deepEqual(urls, [])
  accepted = true
  const installing = manager.install()
  await assert.rejects(manager.check('github'), /正在进行/)
  assert.equal((await installing).launched, true)
  assert.equal(installs, 1)
  assert.deepEqual(urls, ['https://github.com/Link6/LinkDesk/releases/download/v1.10.0/' + assets[0].name, cdn])
  assert.equal(progress.at(-1), 100)
  await assert.rejects(manager.install(), /先检查/)
  assert.deepEqual(await fs.readdir(dir), [])
})

test('tampering, truncation, unsafe redirects and failed requests never start a package', async t => {
  const dir = await scratch(t)
  for (const response of [new Response(Buffer.alloc(bytes.length)), new Response('short'), new Response(Buffer.alloc(100)),
    Response.redirect('https://example.com/file'), new Response(null, { status:404 })]) {
    const manager = manageUpdates(dir, {
      local:null, latest:async () => select(release), confirm:async () => true,
      download:(item, file) => download(item, file, () => {}, async () => response),
      install:() => assert.fail('unexpected launch')
    })
    await manager.check('github')
    await assert.rejects(manager.install(), /校验|大小|地址|未找到/)
    assert.deepEqual(await fs.readdir(dir), [])
    await assert.rejects(manager.install(), /先检查/)
  }
})

test('Mac replacement preserves the old bundle and rolls back a failed second move', async t => {
  const dir = await scratch(t)
  const current = join(dir, 'LinkDesk.app'), backup = join(dir, 'previous.app'), next = join(dir, 'new.app')
  await fs.mkdir(current)
  await fs.writeFile(join(current, 'old'), 'ok')
  assert.throws(() => replaceBundle(current, next, backup))
  assert.equal(await fs.readFile(join(current, 'old'), 'utf8'), 'ok')
  await fs.mkdir(next)
  await fs.writeFile(join(next, 'new'), 'ready')
  replaceBundle(current, next, backup)
  assert.equal(await fs.readFile(join(current, 'new'), 'utf8'), 'ready')
  assert.equal(await fs.readFile(join(backup, 'old'), 'utf8'), 'ok')
  assert.throws(() => replaceBundle(current, next, backup), /已存在/)
})
