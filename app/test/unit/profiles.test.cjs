const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { readSettings, remember, saveProfile, resolveDevice, editHistory, preferences, openStore,
  profile, presets, markConnected, deviceOptions } = require('../../electron/main/storage/profiles.cjs')
const { target } = require('../../electron/main/connection/endpoint.ts')

const device = { name: '工作台', host: 'mac.local', port: 5900, mode: 'ard',
  username: 'fixture', password: 'test-only' }

test('0.1 settings migrate with safe defaults and an explicit profile schema', () => {
  const data = readSettings({ binary: 'gateway', recent: [null, { host: '' }, { ...device, id: 'mac', unknown: 1 }] })
  assert.deepEqual(data.preferences, { smartKeys: true, autoStart: true, fullscreen: false, autoUpdate: true, autoPing: true })
  assert.deepEqual(data.recent, [{ id: 'mac', name: '工作台', host: 'mac.local', port: 5900,
    mode: 'ard', username: 'fixture', favorite: false, lastUsed: 0 }])
  assert.equal(data.binary, 'gateway')
  assert.deepEqual(preferences({ smartKeys: false, autoStart: 0, other: true }),
    { smartKeys: false, autoStart: true, fullscreen: false, autoUpdate: true, autoPing: true })
})

test('reconnecting keeps a favorite even after the regular history fills', () => {
  let list = editHistory(remember([], device), 'mac.local:5900', 'favorite')
  for (let i = 0; i < 30; i++) list = remember(list, { ...device, host: i + '.local' })
  assert.equal(list.length, 21)
  list = remember(list, { ...device, name: '新名字' }, 123)
  assert.equal(list.length, 21)
  assert.equal(list[0].favorite, true)
  assert.equal(list[0].name, '新名字')
  assert.equal(list[0].lastUsed, 123)
  assert.equal(editHistory(list, list[0].id, 'forget').length, 20)
  assert.throws(() => editHistory(list, 'missing', 'forget'))
})

test('only valid addresses, ports and connection modes reach the gateway', () => {
  for (const patch of [{ mode: 'unknown' }, { host: 'x?y' }, { host: 'a/b' }, { host: ' ' },
    { port: 0 }, { port: 65536 }, { password: '' }, { username: '' }, { password: 'a\nb' }]) {
    assert.throws(() => target({ ...device, ...patch }))
  }
  assert.equal(target({ ...device, host: '[::1]' }).host, '::1')
  const vnc = target({ ...device, mode: 'vnc', password: '' })
  assert.equal(vnc.username, '')
})

async function tempProfiles(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'linkdesk-settings-test-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return { file: path.join(dir, 'devices.json'), legacy: path.join(dir, 'old.json') }
}

test('first LinkDesk launch imports only known settings and leaves the source intact', async t => {
  const { file, legacy } = await tempProfiles(t)
  const source = JSON.stringify({
    binary: 'C:/gateway/zdesk.exe', token: 'private',
    preferences: { fullscreen: true, autoStart: false, smartKeys: false, other: 'private' },
    recent: [null, { ...device, id: 'mac', lastUsed: 123, favorite: true, extra: 'private' }]
  })
  await fs.writeFile(legacy, source)
  const store = await openStore(file, legacy)
  assert.equal(store.migrationWarning, '')
  assert.deepEqual(store.value, {
    binary: 'C:/gateway/zdesk.exe',
    preferences: { fullscreen: true, autoStart: false, smartKeys: false, autoUpdate: true, autoPing: true },
    recent: [{ id: 'mac', name: '工作台', host: 'mac.local', port: 5900,
      mode: 'ard', username: 'fixture', favorite: true, lastUsed: 123 }]
  })
  const disk = await fs.readFile(file, 'utf8')
  assert.deepEqual(JSON.parse(disk), store.value)
  assert.doesNotMatch(disk, /password|test-only|private/)
  await store.change(() => ({ recent: [] }))
  assert.deepEqual((await openStore(file, legacy)).value.recent, [])
  assert.equal(await fs.readFile(legacy, 'utf8'), source)
})

test('invalid optional fields leave a usable profile through import, edit and restart', async t => {
  const { file, legacy } = await tempProfiles(t)
  await fs.writeFile(legacy, JSON.stringify({
    preferences: 'unknown',
    recent: [false, 'unknown', { ...device, id: 'mac', port: '5900', lastUsed: '123',
      lastSaved: 321, lastConnected: -1, options: 4,
      transfer: { method: 'sftp', port: '22', username: 'fixture', directory: 'Desktop',
        fingerprint: 'SHA256:' + 'a'.repeat(43) } }]
  }))
  const store = await openStore(file, legacy)
  await store.change(({ recent }) => ({ recent: editHistory(recent, 'mac', 'favorite') }))
  const restarted = await openStore(file)
  assert.deepEqual(restarted.value.preferences, preferences())
  assert.deepEqual(restarted.value.recent, [{ id: 'mac', name: '工作台', host: 'mac.local', port: 5900,
    mode: 'ard', username: 'fixture', favorite: true, lastUsed: 0, lastSaved: 321 }])
})

test('missing or damaged legacy data leaves both paths untouched, damaged current data still triggers backup', async t => {
  const { file, legacy } = await tempProfiles(t)
  assert.equal((await openStore(file, legacy)).migrationWarning, '')
  await fs.writeFile(legacy, '{bad')
  const store = await openStore(file, legacy)
  assert.ok(store.migrationWarning)
  assert.deepEqual(store.value, readSettings())
  assert.equal(await fs.readFile(legacy, 'utf8'), '{bad')
  await assert.rejects(fs.stat(file), { code: 'ENOENT' })
  await fs.writeFile(file, '{current')
  await assert.rejects(openStore(file, legacy), SyntaxError)
  assert.equal(await fs.readFile(file, 'utf8'), '{current')
})

test('simultaneous imports keep the first published settings without leaving temporary files', async t => {
  const { file, legacy } = await tempProfiles(t)
  const other = legacy + '.other'
  await fs.writeFile(legacy, JSON.stringify({ binary: 'one' }))
  await fs.writeFile(other, JSON.stringify({ binary: 'two' }))
  const [a, b] = await Promise.all([openStore(file, legacy), openStore(file, other)])
  assert.ok(['one', 'two'].includes(a.value.binary))
  assert.deepEqual(a.value, b.value)
  assert.deepEqual(a.value, (await openStore(file)).value)
  assert.equal((await fs.readdir(path.dirname(file))).length, 3)
})

test('concurrent writes merge, failed edits recover and passwords never persist', async t => {
  const { file } = await tempProfiles(t)
  const store = await openStore(file)
  await Promise.all([
    store.change(data => ({ recent: remember(data.recent, device) })),
    store.change(data => ({ preferences: preferences({ autoStart: false }, data.preferences) })),
    store.change(data => ({ recent: editHistory(data.recent, 'mac.local:5900', 'favorite') }))
  ])
  await assert.rejects(store.change(() => { throw Error('cancel') }))
  await store.change(data => ({ preferences: preferences({ fullscreen: true }, data.preferences) }))
  const disk = await fs.readFile(file, 'utf8')
  assert.doesNotMatch(disk, /password|test-only/)
  const reopened = await openStore(file)
  assert.deepEqual(reopened.value.preferences, { smartKeys: true, autoStart: false, fullscreen: true, autoUpdate: true, autoPing: true })
  assert.equal(reopened.value.recent[0].favorite, true)
})

test('device overrides inherit defaults without letting incompatible window modes coexist', () => {
  const global = { smartKeys: false, fullscreen: true, autoStart: false }
  const scenes = presets(global)
  assert.equal(scenes.default.keyMode, 'native')
  assert.equal(scenes.default.smartKeys, false)
  assert.equal(scenes.office.keyMode, 'office')
  assert.equal(scenes.coding.keyMode, 'developer')
  assert.equal(scenes.video.audio, true)
  assert.equal(scenes.travel.quality, 'save')
  assert.equal(scenes.watch.clipboard, 'off')
  assert.equal(scenes.watch.fullscreen, false)
  assert.equal(scenes.watch.autoStart, false)
  const config = deviceOptions({ scene: 'video', mini: true, zoom: '150', keyMode: 'custom' }, global)
  assert.equal(config.fullscreen, false)
  assert.equal(config.audio, true)
  assert.equal(config.smartKeys, true)
  assert.equal(config.zoom, '150')
  assert.deepEqual(deviceOptions({ scene: 'constructor', unknown: 9, quality: 10, zoom: '1073' }, global), scenes.default)
  assert.equal(preferences({ autoUpdate: false }).autoUpdate, false)
  assert.equal(preferences({ autoPing: false }).autoPing, false)
})

test('each device keeps its toolbar style and unknown values use a transparent background', () => {
  assert.equal(deviceOptions({}).glass, 'clear')
  for (const glass of ['clear', 'frosted', 'contrast']) {
    const row = profile({ ...device, options: { glass } })
    assert.equal(deviceOptions(row.options).glass, glass)
  }
  const invalid = profile({ ...device, options: { glass: 'unknown' } })
  assert.equal(invalid.options, undefined)
  assert.equal(deviceOptions(invalid.options).glass, 'clear')
})

test('per-device options, alternate address, wake and shortcuts survive a restart without temporary data', async t => {
  const { file } = await tempProfiles(t)
  const store = await openStore(file)
  const entry = { ...device, wakeMac: 'ac-de-48-00-11-ff', backupHost: '[::1]', backupPort: 5933,
    autoBackup: true, useBackup: true, options: { scene: 'coding', zoom: '125', code: 'private' },
    input: { mode: 'developer', quick: ['interrupt', 'private'], password: 'private', gestures: { up: 'private' } } }
  await store.change(state => ({ recent: remember(state.recent, entry, 10) }))
  const row = (await openStore(file)).value.recent[0]
  assert.equal(row.backupHost, '::1')
  assert.equal(row.backupPort, 5933)
  assert.equal(row.autoBackup, true)
  assert.equal(row.wakeMac, 'AC:DE:48:00:11:FF')
  assert.deepEqual(row.options, { scene: 'coding', zoom: '125' })
  assert.deepEqual(row.input.quick, ['interrupt'])
  assert.ok(!row.lastConnected)
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /useBackup|password|test-only|private/)
  const connected = markConnected([row], row.id, 20)
  const next = remember(connected, { ...device, options: {} }, 30)[0]
  assert.equal(next.lastConnected, 20)
  assert.equal(next.lastUsed, 30)
  assert.deepEqual(next.input, row.input)
  assert.equal(next.options, undefined)
  assert.equal(next.backupHost, undefined)
  assert.equal(next.wakeMac, undefined)
  assert.throws(() => profile({ ...device, wakeMac: 'invalid' }))
  assert.throws(() => profile({ ...device, backupHost: 'x/y' }))
  assert.throws(() => profile({ ...device, backupHost: 'x', backupPort: 70000 }))
})

test('explicitly saved profiles persist independently of the 20-entry connection history', async t => {
  const { file } = await tempProfiles(t)
  const store = await openStore(file)
  const draft = { ...device, name:'离线设备', options:{scene:'coding', glass:'frosted'},
    backupHost:'alt.local', autoBackup:true, useBackup:true, lastUsed:9, lastConnected:11, favorite:true }
  const saved = saveProfile([], draft, 100)
  assert.equal(saved[0].lastUsed, 0)
  assert.equal(saved[0].lastConnected, undefined)
  assert.equal(saved[0].favorite, false)
  let recent = saved
  for (let i = 0; i < 24; ++i) recent = remember(recent, { ...device, host:'other-' + i + '.local' })
  await store.change(() => ({ recent }))
  const restored = (await openStore(file)).value.recent
  assert.equal(restored.length, 21)
  assert.deepEqual(restored.at(-1), saved[0])
  assert.equal(restored.at(-1).lastSaved, 100)
  assert.equal(restored.at(-1).autoBackup, true)
  assert.doesNotMatch(await fs.readFile(file, 'utf8'), /password|test-only|useBackup/)
  const opened = remember(restored, device, 200)
  assert.equal(opened[0].lastSaved, 100)
  assert.equal(opened[0].lastUsed, 200)
  assert.deepEqual(opened[0].options, draft.options)
})

test('offline edits preserve favorites, preferences and real usage until the identity changes', () => {
  const original = { ...device, id:'discovered', input:{ quick:['interrupt'] }, options:{ glass:'contrast' } }
  const used = editHistory(markConnected(remember([], original, 40), original.id, 60), original.id, 'favorite')
  const edited = saveProfile(used, { ...device,id:original.id,host:'MAC.local',name:'更新名称' }, 100)
  assert.equal(edited.length, 1)
  assert.equal(edited[0].lastUsed, 40)
  assert.equal(edited[0].lastConnected, 60)
  assert.equal(edited[0].lastSaved, 100)
  assert.equal(edited[0].favorite, true)
  assert.deepEqual(edited[0].input, used[0].input)
  assert.deepEqual(edited[0].options, used[0].options)
  for (const patch of [{username:'Work'}, {host:'new.local'}, {port:6000}, {mode:'ard-high-performance'}]) {
    const [moved] = saveProfile(edited, { ...edited[0], ...patch, options:{} }, 120)
    assert.equal(moved.id, original.id)
    assert.equal(moved.lastConnected, undefined)
    assert.equal(moved.lastUsed, 0)
    assert.equal(moved.favorite, true)
    assert.equal(moved.options, undefined)
    if (patch.host || patch.port) assert.equal(moved.manualAddress, true)
  }
})

test('moving a device cannot overwrite another entry or take over a later device at the old address', () => {
  const first = saveProfile([], device)
  const next = { ...first[0], host:'moved.local' }
  const moved = saveProfile(first, next)
  assert.equal(moved[0].id, first[0].id)
  assert.equal(resolveDevice(moved, { ...device, host:next.host }).id, next.id)
  const fresh = resolveDevice(moved, device, true)
  assert.notEqual(fresh.id, next.id)
  const both = saveProfile(moved, fresh)
  assert.equal(both.length, 2)
  assert.throws(() => resolveDevice(both, device, true), /已保存/)
  assert.throws(() => saveProfile(both, { ...fresh, host:'MOVED.local' }), /另一台设备/)
  assert.equal(resolveDevice(both, device).id, fresh.id)
  assert.equal(both[1].host, next.host)
})

test('different logins sharing one address remain editable without admitting a duplicate save', () => {
  const first = profile(device)
  const other = profile({ ...device, id:'other', username:'User' })
  const recent = [first, other]
  const renamed = saveProfile(recent, { ...other, name:'Second account' })
  assert.equal(renamed[0].name, 'Second account')
  assert.equal(renamed[1], first)
  assert.throws(() => saveProfile(renamed, { ...other, username:device.username }), /另一台设备/)
  assert.throws(() => saveProfile(renamed, { ...other, id:'third' }), /另一台设备/)
})

test('an active unpinned device survives history rotation and is eligible again after closing', () => {
  const first = profile(device)
  let recent = remember([], first, 1)
  const active = new Set([first.id])
  for (let n = 1; n <= 24; n++) {
    recent = remember(recent, { ...device, host:'other-' + n + '.local' }, n+1, active)
  }
  assert.equal(recent.at(-1).id, first.id)
  assert.equal(recent.length, 21)
  active.delete(first.id)
  recent = remember(recent, { ...device, host:'last.local' }, 26, active)
  assert.equal(recent.length, 20)
  assert.ok(!recent.some(item => item.id === first.id))
})
