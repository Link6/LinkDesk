// Run with Electron. Only preload and local renderer code run here.
// All network, session, wake and update actions terminate at mocked IPC.
const { app, BrowserWindow, ipcMain } = require('electron')
const { setTimeout: delay } = require('node:timers/promises')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { readSettings, presets, resolveDevice, saveProfile } = require('../../electron/main/storage/profiles.cjs')
const { version, productName } = require('../../package.json')
const root = path.join(__dirname, '../..')
const cache = path.join(root, '.cache')
fs.mkdirSync(cache, { recursive: true })
app.setPath('userData', fs.mkdtempSync(path.join(cache, 'home-ui-')))
app.disableHardwareAcceleration()
require('../../scripts/build-ui.cjs').bundlePages(root)

function sample(patch = {}) {
  const at = Date.now()
  return {
    ms: 12.4, at, level: 'good', backup: false, auto: true, checking: false, error: null,
    avg: 11.4, min: 10.4, max: 12.4, jitter: 2, failures: 0,
    samples: [{ ms: 10.4, at: at - 30000, error: null }, { ms: 12.4, at, error: null }],
    ...patch
  }
}
function timeout() {
  return sample({ level: 'failed', ms: null, error: 'timeout', avg: null, min: null, max: null, jitter: null,
    failures: 1, samples: [{ ms: null, at: Date.now(), error: 'timeout' }] })
}

const state = {
  ...readSettings({ recent: [{ mode: 'ard', name: '设计室 Mac', id: 'saved', host: 'studio.local', port: 5900,
    username: 'fixture', favorite: true, lastConnected: 1111, options: { scene: 'coding' } }] }),
  productName, version, devices: [], passwordStorage: true, sessions: [
    { name: '个人 Mac', host: 'mac.local', mode: 'ard', id: 'one', status: 'connected', ping: sample({ backup: true }) },
    { name: '办公室', host: 'office.local', mode: 'rdp', id: 'two', status: 'reconnecting', ping: timeout() }
  ]
}
state.scenes = presets(state.preferences)
state.recent[0].options.glass = 'contrast'
const actions = {}
const attempts = []
const probes = []
let failOnce = false
ipcMain.handle('snapshot', () => state)
ipcMain.handle('settings', (event, patch) => {
  Object.assign(state.preferences, patch)
  event.sender.send('devices', state)
  return {}
})
ipcMain.handle('test-ping', async (event, id) => {
  probes.push(id)
  const device = state.sessions.find(item => item.id === id) || state.recent.find(item => item.id === id)
  if (!device) return { error: '找不到模拟设备' }
  device.ping = { ...device.ping, checking: true }
  event.sender.send('devices', state)
  await delay(40)
  device.ping = probes.length === 3 ? timeout() : sample({ backup: !!device.ping.backup, auto: false })
  event.sender.send('devices', state)
  return { ping: device.ping }
})
ipcMain.handle('save-device', async (event, input) => {
  const { password, ...settings } = input
  attempts.push({ ...settings, includedPassword: Object.hasOwn(input, 'password'), hasText: !!password })
  await delay(10)
  try {
    const record = resolveDevice(state.recent, input, true)
    const previous = state.recent.find(item => item.id === record.id)
    state.recent = saveProfile(state.recent, { ...record, options: input.options })
    const passwordSaved = input.savePassword === true || (!!previous?.passwordSaved && !input.confirmPasswordReset)
    state.recent[0].passwordSaved = passwordSaved
    event.sender.send('devices', state)
    return { id: record.id, passwordSaved }
  } catch (error) { return { error: error.message } }
})
for (const key of ['focus-viewer', 'connect', 'wake', 'check-update', 'install-update', 'forget-password', 'clear-passwords']) {
  ipcMain.handle(key, (_, value) => {
    if (key === 'connect') {
      const { password, ...settings } = value
      actions[key] = { ...settings, hasText: !!password }
      if (failOnce) {
        failOnce = false
        return { error: '测试连接失败' }
      }
    } else actions[key] = value ?? true
    if (key === 'forget-password' || key === 'clear-passwords') {
      for (const record of state.recent) {
        if (key === 'clear-passwords' || record.id === value) record.passwordSaved = false
      }
    }
    return { message: 'ok', available: '1.1.0' }
  })
}
async function check() {
  await app.whenReady()
  const overlay = process.platform === 'win32' ? {
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#32465e', height: 38 }
  } : {}
  // This suite covers Windows-specific controls even on a Mac build host.
  const preload = path.join(app.getPath('userData'), 'home-preload.cjs')
  fs.writeFileSync(preload, fs.readFileSync(path.join(root, 'electron/preload/home.cjs'), 'utf8')
    .replace('platform: process.platform', "platform: 'win32'"))
  const win = new BrowserWindow({ width: 1060, height: 740, show: false, ...overlay,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false, preload } })
  win.removeMenu()
  const errors = []
  win.webContents.on('console-message', event => { if (event.level === 'error') { console.error(event.message); errors.push(event.message) } })
  const run = script => win.webContents.executeJavaScript(script, true)
  const publish = async () => {
    win.webContents.send('devices', state)
    await delay(60)
  }
  const type = (field, value) => run("el('" + field + "').value=" + JSON.stringify(value) +
    ";el('" + field + "').dispatchEvent(new Event('input'))")
  const capture = async name => {
    await win.webContents.capturePage()
    await delay(240)
    const page = await win.webContents.capturePage()
    fs.writeFileSync(path.join(cache, 'workspace-' + name + '.png'), page.resize({ width: win.getContentSize()[0] }).toPNG())
  }
  const verifyChrome = async () => {
    const result = await run(`(() => {
      const title = el('window-titlebar')
      const caption = navigator.windowControlsOverlay?.getTitlebarAreaRect()
      const rect = title.getBoundingClientRect()
      const region = node => getComputedStyle(node).getPropertyValue('-webkit-app-region')
      return {
        drag: region(title), manual: region(el('manual')), quick: region(el('quick-host')),
        top: rect.top, right: rect.right, width: innerWidth, safe: caption?.width || 0,
        titleRight: title.querySelector('h1').getBoundingClientRect().right,
        aligned: Math.abs(title.querySelector('h1').getBoundingClientRect().left - el('quick').getBoundingClientRect().left) < 1,
        field: el('quick-host').clientWidth, fits: document.body.scrollWidth <= innerWidth
      }
    })()`)
    assert.equal(result.drag, 'drag')
    assert.equal(result.quick, 'no-drag')
    assert.equal(result.manual, 'no-drag')
    assert.equal(result.top, 0)
    if (process.platform === 'win32') assert.ok(result.safe > 0 && result.safe < result.width, JSON.stringify(result))
    assert.ok(result.right <= (result.safe || result.width - 110) + 1, JSON.stringify(result))
    assert.ok(result.titleRight <= result.right && result.fits && result.field >= 225, JSON.stringify(result))
    assert.ok(result.aligned, JSON.stringify(result))
  }
  await win.loadFile(path.join(root, 'frontend/index.html'))
  await run("window.el = id => document.getElementById(id); void 0")
  for (let i = 0; i < 100 && !await run("el('version').textContent"); i++) await delay(40)
  assert.deepEqual(errors, [])
  assert.equal(await run("document.querySelector('.brand').textContent.trim()"), productName)
  assert.ok(await run("document.querySelector('.brand img').naturalWidth > 0"))
  await verifyChrome()
  await capture('titlebar')
  win.setContentSize(744, 531)
  await capture('titlebar-compact')
  await verifyChrome()
  await run("el('manual').click()")
  assert.equal(await run("el('editor').open && !el('host').value"), true)
  await run("el('cancel').click()")
  win.setContentSize(1060, 740)
  assert.equal(await run("el('sessions').childElementCount"), 2)
  await run("el('favorites').click(); el('sessions').lastChild.click()")
  await capture('sessions')
  assert.deepEqual(probes, [])
  assert.match(await run("el('sessions').firstChild.querySelector('.session-ping').textContent"), /备用 TCP 12.4 ms/)
  assert.match(await run("el('sessions').lastChild.querySelector('.session-ping').textContent"), /主线 TCP 超时/)
  assert.equal(await run("document.querySelector('.device .ping-button').textContent.trim()"), '测延迟')
  await run("document.querySelector('.device .ping-button').click(); document.querySelector('.device .ping-button').click()")
  await delay(140)
  assert.deepEqual(probes, ['saved'])
  assert.equal(await run("document.querySelector('.device .ping-button').dataset.level"), 'good')
  assert.match(await run("document.querySelector('.device .ping-button').title"), /上次检测/)
  assert.equal(await run("el('editor').open"), false)
  await capture('tcp')
  assert.equal(actions['focus-viewer'], 'two')
  await run("window.dispatchEvent(new KeyboardEvent('keydown',{ctrlKey:true,code:'Digit1'}))")
  await delay(60)
  assert.equal(actions['focus-viewer'], 'one')
  await run("el('diagnose').click()")
  assert.equal(await run("el('diag-sessions').childElementCount"), 2)
  assert.match(await run("el('diag-sessions').firstChild.textContent"), /备用地址/)
  assert.equal(await run("document.querySelector('.ping-avg').textContent"), '11.4 ms')
  assert.equal(await run("document.querySelector('.ping-jitter').textContent"), '2 ms')
  assert.equal(await run("el('diag-sessions').lastChild.querySelector('.ping-failures').textContent"), '1 / 1')
  await capture('tcp-details')
  await run("el('diag-sessions').firstChild.querySelector('.ping-button').click()")
  await delay(140)
  assert.deepEqual(probes, ['saved', 'one'])
  await run("el('diagnostics').close();document.querySelector('.row').click()")
  assert.equal(await run("el('keyMode').value"), 'developer')
  assert.equal(await run("el('device-audio').checked"), false)
  assert.equal(await run("el('device-resolution').value"), 'auto')
  assert.match(await run("el('device-resolution').selectedOptions[0].textContent"), /推荐 · \d+×\d+/)
  await run("el('device-virtualDisplay').click()")
  assert.equal(await run("!!el('device-resolution')"), false)
  await run("el('device-virtualDisplay').click()")
  assert.equal(await run("el('save-password').checked"), false)
  assert.equal(await run("el('save-password').disabled"), true)
  await type('password', 'sample')
  await run("el('save-password').click();el('reveal').click()")
  await run("el('mode').value='ard-high-performance';el('mode').dispatchEvent(new Event('change', { bubbles:true }))")
  assert.equal(await run("el('password').type"), 'password')
  assert.equal(await run("el('password').value"), '')
  assert.equal(await run("el('save-password').checked"), false)
  assert.equal(await run("el('device-audio').checked"), true)
  assert.equal(await run("!!el('device-resolution')"), false)
  await capture('editor')
  win.setContentSize(744, 531)
  await capture('compact')
  assert.equal(await run("el('editor').scrollWidth <= el('editor').clientWidth"), true)
  await run("el('scene').value='watch';el('scene').dispatchEvent(new Event('change', { bubbles:true }))")
  assert.equal(await run("el('device-mini').checked"), true)
  await run("el('device-fullscreen').click();el('show-network').click();el('autoBackup').click();el('wakeMac').value='10:20:30:40:50:60';el('wake').click()")
  assert.equal(await run("el('device-mini').checked"), false)
  await capture('network')
  assert.equal(actions.wake, '10:20:30:40:50:60')
  await type('password', 'sample')
  await run("el('connection').requestSubmit()")
  assert.match(await run("el('error').textContent"), /备用地址/)
  assert.equal(actions.connect, undefined)
  await run("el('backup').value='[::1]:5901';el('connection').requestSubmit()")
  await delay(150)
  assert.equal(actions.connect.backupHost, '::1')
  assert.equal(actions.connect.backupPort, 5901)
  assert.equal(actions.connect.autoBackup, true)
  assert.equal(actions.connect.options.scene, 'watch')
  assert.equal(actions.connect.options.glass, 'contrast')
  assert.equal(actions.connect.options.mini, false)
  assert.equal(actions.connect.options.fullscreen, true)
  assert.equal(actions.connect.savePassword, false)
  assert.equal(actions.connect.useSavedPassword, false)
  assert.equal(await run("el('password').value"), '')
  state.recent[0].passwordSaved = true
  state.devices = [{ id: 'saved', host: 'changed.local', port: 5900, name: '设计室 Mac' }]
  await publish()
  await run("el('near').click();document.querySelector('.row').click()")
  assert.equal(await run("el('host').value"), 'changed.local')
  assert.equal(await run("el('password').required"), true)
  assert.equal(await run("el('forget-password').hidden"), true)
  await run("el('cancel').click();el('favorites').click();document.querySelector('.row').click()")
  assert.equal(await run("el('host').value"), 'studio.local')
  assert.equal(await run("el('password').value"), '')
  assert.equal(await run("el('password').required"), false)
  assert.equal(await run("el('forget-password').hidden"), false)
  await capture('saved-compact')
  assert.ok(await run("el('editor').getBoundingClientRect().top >= 38"))
  assert.equal(await run("el('editor').scrollHeight <= el('editor').clientHeight"), true)
  win.setContentSize(1060, 740)
  await capture('saved')
  assert.ok(await run("el('editor').getBoundingClientRect().top >= 38"))
  for (const [field, changed, original] of [
    ['port', '5999', '5900'], ['host', 'different.local', 'STUDIO.local'], ['username', 'Fixture', ' fixture ']
  ]) {
    await type('password', 'sample')
    await run("el('save-password').click();el('reveal').click()")
    await type(field, changed)
    assert.equal(await run("el('forget-password').hidden"), true)
    assert.equal(await run("el('password').value"), '')
    assert.equal(await run("el('password').type"), 'password')
    assert.equal(await run("el('save-password').checked"), false)
    await type(field, original)
    assert.equal(await run("el('forget-password').hidden"), false)
  }
  await run("el('show-network').click();el('useBackup').click()")
  assert.equal(await run("el('password').required"), true)
  assert.equal(await run("el('forget-password').hidden"), true)
  await type('password', 'sample')
  assert.equal(await run("el('save-password').disabled"), true)
  await run("el('useBackup').click();el('autoBackup').click();el('backup').value='secondary.local'")
  assert.equal(await run("el('password').value"), '')
  assert.equal(await run("el('password').required"), false)
  failOnce = true
  await run("el('connection').requestSubmit()")
  await delay(80)
  assert.equal(actions.connect.useSavedPassword, true)
  assert.equal(actions.connect.savePassword, false)
  assert.equal(actions.connect.hasText, false)
  assert.equal(actions.connect.id, 'saved')
  assert.equal(await run("el('submit').disabled"), false)
  assert.match(await run("el('error').textContent"), /测试连接失败/)
  await type('password', 'sample')
  await run("el('reset-options').click();el('save-password').click();el('connection').requestSubmit()")
  assert.equal(await run("el('password').value"), '')
  await delay(100)
  assert.equal(actions.connect.useSavedPassword, false)
  assert.equal(actions.connect.savePassword, true)
  assert.equal(actions.connect.hasText, true)
  assert.equal(actions.connect.options.glass, undefined)
  await run("document.querySelector('.row').click();el('forget-password').click()")
  assert.equal(await run("el('confirmation').open"), true)
  assert.equal(actions['forget-password'], undefined)
  await run("el('confirm-forget').click()")
  await delay(100)
  assert.equal(actions['forget-password'], 'saved')
  assert.equal(await run("el('password').required"), true)
  assert.equal(await run("el('forget-password').hidden"), true)
  await run("el('cancel').click()")
  state.recent[0].passwordSaved = true
  state.passwordStorage = false
  await publish()
  await run("document.querySelector('.row').click()")
  assert.equal(await run("el('save-password-choice').hidden"), true)
  assert.equal(await run("el('password').required"), true)
  await run("el('cancel').click()")
  state.passwordStorage = true
  await publish()
  win.setContentSize(744, 531)
  await run("el('settings').click();el('update-folder').click()")
  await capture('updates')
  assert.ok(await run("el('preferences').scrollHeight <= el('preferences').clientHeight"))
  assert.equal(actions['check-update'], 'choose')
  assert.equal(await run("el('update-install').hidden"), false)
  assert.equal(await run("el('autoPing').checked"), true)
  await run("el('autoPing').click()")
  await delay(60)
  assert.equal(state.preferences.autoPing, false)
  await run("el('clear-passwords').click()")
  assert.equal(actions['clear-passwords'], undefined)
  await run("el('confirm-forget').click()")
  await delay(100)
  assert.equal(actions['clear-passwords'], true)
  assert.equal(await run("el('clear-passwords').disabled"), true)
  state.devices = []
  state.recent[0].wakeMac = '10:20:30:40:50:60'
  await publish()
  await run("el('preferences').close();el('recent').click();document.querySelector('.device .ping-button').click()")
  await delay(140)
  assert.deepEqual(probes, ['saved', 'one', 'saved'])
  assert.equal(await run("document.querySelector('.device .ping-button').dataset.level"), 'failed')
  assert.match(await run("document.querySelector('.device .ping-button').textContent"), /超时/)
  state.recent[0].ping = sample({ at: Date.now() - 89900, ms: 214.6, level: 'slow' })
  await publish()
  // The renderer may be scheduled late on a busy CI runner. Wait for the
  // existing reading to age without publishing another device snapshot.
  const level = () => run("document.querySelector('.device .ping-button').dataset.level")
  const deadline = Date.now() + 5000
  while (await level() !== 'stale' && Date.now() < deadline) await delay(40)
  assert.equal(await level(), 'stale')
  assert.match(await run("document.querySelector('.device .ping-button').textContent"), /过期/)
  await capture('tcp-compact')
  assert.ok(await run("el('list').scrollWidth <= el('list').clientWidth"))
  assert.deepEqual(probes, ['saved', 'one', 'saved'])
  // Confirming an edited endpoint retains the original row and its favorite.
  const lastConnection = actions.connect
  state.devices = [{ id: 'saved', host: 'changed.local', port: 5900, name: '设计室 Mac' }]
  state.recent[0].passwordSaved = true
  await publish()
  await run("el('favorites').click();document.querySelector('.row').click()")
  assert.equal(await run("el('save-device').type"), 'button')
  assert.equal(await run("el('submit').type"), 'submit')
  await run("el('device-resolution').value='1600x900';el('device-resolution').dispatchEvent(new Event('change', { bubbles:true }))")
  await type('host', 'manual.local')
  await run("el('save-device').click()")
  assert.ok(await run("el('confirmation').open"))
  await capture('save-warning')
  await run("el('confirmation').querySelector('.close').click()")
  assert.equal(attempts.length, 0)
  await run("el('save-device').click();el('confirm-forget').click()")
  await delay(120)
  assert.equal(attempts.length, 1)
  assert.equal(attempts[0].confirmPasswordReset, true)
  assert.equal(attempts[0].id, 'saved')
  assert.equal(attempts[0].manualAddress, true)
  assert.equal(attempts[0].options.resolution, '1600x900')
  assert.equal(attempts[0].includedPassword, false)
  assert.equal(state.recent.length, 1)
  assert.equal(state.recent[0].favorite, true)
  assert.equal(state.recent[0].passwordSaved, false)
  assert.equal(await run("el('favorites').getAttribute('aria-pressed')"), 'true')
  assert.match(await run("el('list').querySelector('small').textContent"), /manual.local.*已保存，未连接/)
  await run("el('near').click();document.querySelector('.row').click()")
  assert.equal(await run("el('host').value"), 'manual.local')
  assert.equal(await run("el('device-resolution').value"), '1600x900')
  await run("el('cancel').click();el('manual').click()")
  await type('host', 'bad host')
  await type('username', 'sandbox')
  await run("el('save-device').click()")
  assert.match(await run("el('error').textContent"), /地址/)
  await type('host', 'other.local')
  await type('username', '  ')
  await run("el('save-device').click()")
  assert.match(await run("el('error').textContent"), /账户/)
  await type('username', 'sandbox')
  await run("el('show-network').click();el('useBackup').click();el('save-device').click()")
  assert.match(await run("el('error').textContent"), /备用地址/)
  assert.equal(attempts.length, 1)
  await type('backup', 'spare.local')
  await type('password', 'sample')
  await run("el('save-device').click();el('save-device').click()")
  await delay(120)
  assert.equal(attempts.length, 2)
  assert.equal(attempts[1].includedPassword, false)
  assert.equal(attempts[1].savePassword, undefined)
  assert.equal(attempts[1].backupHost, 'spare.local')
  assert.equal(await run("el('recent').getAttribute('aria-pressed')"), 'true')
  assert.match(await run("el('notice').textContent"), /未连接.*未保存/)
  await capture('offline')
  // Duplicate save reports an error and leaves the draft editable. Ctrl+S
  // retries without any implicit connection, including when password is empty.
  await run("el('manual').click()")
  await type('host', 'other.local')
  await type('username', 'sandbox')
  const shortcut = () => run("window.dispatchEvent(new KeyboardEvent('keydown',{ctrlKey:true,code:'KeyS'}))")
  await shortcut()
  await delay(120)
  assert.equal(attempts.length, 3)
  assert.match(await run("el('error').textContent"), /已保存/)
  assert.equal(await run("el('editor').open && !el('fields').disabled && !el('save-device').disabled"), true)
  await type('host', 'unique.local')
  await shortcut()
  await delay(120)
  assert.equal(attempts[3].includedPassword, false)
  assert.equal(await run("el('editor').open"), false)
  state.recent[0].ping = sample({ ms: 123.4, level: 'fair' })
  state.recent[1].ping = sample({ ms: 336.5, level: 'slow' })
  await publish()
  await run("el('recent').click()")
  assert.deepEqual(await run("Array.from(document.querySelectorAll('.device .ping-button')).slice(0, 2).map(b => b.dataset.level)"), ['fair', 'slow'])
  assert.deepEqual(probes, ['saved', 'one', 'saved'])
  // Saving a typed password is explicit and does not invoke the gateway.
  await run("document.querySelector('.row').click()")
  await type('password', 'sample')
  await run("el('save-password').click()")
  await shortcut()
  await delay(120)
  assert.equal(attempts[4].hasText, true)
  assert.equal(attempts[4].savePassword, true)
  assert.match(await run("el('notice').textContent"), /已加密保存.*尚未验证/)
  await run("document.querySelector('.row').click()")
  await type('alias', '我的设备')
  await shortcut()
  await delay(120)
  assert.equal(attempts[5].includedPassword, false)
  assert.equal(attempts[5].confirmPasswordReset, undefined)
  // An unsaved Bonjour entry has no previous address to compare in the store.
  // Pin its edited address immediately and preserve it on rediscovery.
  state.devices = [{ id: 'discovered', host: 'first.local', port: 5900, name: '新设备' }]
  await publish()
  await run("el('near').click();document.querySelector('.row').click()")
  await type('host', 'pinned.local')
  await run("el('mode').value='vnc';el('mode').dispatchEvent(new Event('change', { bubbles:true }));el('save-device').click()")
  await delay(120)
  assert.equal(attempts[6].manualAddress, true)
  assert.equal(attempts[6].id, 'discovered')
  assert.equal(attempts[6].username, '')
  assert.equal(state.recent[0].manualAddress, true)
  state.devices[0].host = 'second.local'
  await publish()
  await run("el('near').click();document.querySelector('.row').click()")
  assert.equal(await run("el('host').value"), 'pinned.local')
  await run("el('cancel').click()")
  assert.ok(attempts.every(item => !Object.hasOwn(item, 'useBackup') && !Object.hasOwn(item, 'useSavedPassword')))
  assert.equal(actions.connect, lastConnection)
  assert.equal(await run("el('editor').open"), false)
  await run(`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el('search'), 'missing.local')
    el('search').dispatchEvent(new Event('input', { bubbles:true }))`)
  assert.equal(await run("el('empty-title').textContent"), '没有匹配的设备')
  await run("el('empty-action').click()")
  assert.equal(await run("el('search').value"), '')
  assert.equal(await run("el('list').childElementCount"), 1)
  await run("el('quick-host').value='[::1]:3389'; el('quick').requestSubmit()")
  assert.deepEqual(await run("[el('host').value,el('port').value,el('mode').value]"), ['::1','3389','rdp'])
  await run("el('cancel').click();el('help').click()")
  assert.ok(await run("el('guide').open && el('mac-guide').hidden && !el('windows-guide').hidden"))
  assert.deepEqual(errors, [])
  win.destroy()
  console.log('PASS: window overlay, TCP reports, workspace, scenes, toolbar preference, alternate routes, password opt-in, reuse flags, deletion, updates, independent save and Ctrl+S')
}
check().then(() => app.quit(), error => { console.error(error); app.exit(1) })
