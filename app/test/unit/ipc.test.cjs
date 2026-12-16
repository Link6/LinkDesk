const test = require('node:test')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const { desktopFeatures } = require('../../electron/main/connection/runtime.cjs')
const { registerActions } = require('../../electron/main/ipc/register.ts')
const { accepts, requests } = require('../../electron/main/ipc/requests.ts')
const { normalizeInput } = require('../../shared/input/input-tools.js')

function fixture(platform) {
  const handlers = new Map(), calls = []
  const page = __filename
  function windowFor(id, url) {
    const sender = { id, mainFrame:{ url } }
    return { win:{ webContents:sender, isDestroyed:() => false }, event:{ sender, senderFrame:sender.mainFrame } }
  }
  const home = windowFor(1, pathToFileURL(page).href)
  const origin = 'http://127.0.0.1:12345'
  const viewer = windowFor(2, origin + '/display/2')
  const entry = { win:viewer.win, c:{ engine:{ origin } } }
  registerActions({
    features:desktopFeatures(platform), home:home.win, page, devices:{}, updates:{},
    windows:{ get:id => id === 2 ? entry : undefined, fileAction:(target,data) => target.files.action(data) },
    sessions:{ deviceAction:request => { calls.push(request) } }
  }, { handle(key, fn) { assert.ok(!handlers.has(key)); handlers.set(key, fn) } })
  return { handlers, entry, calls, home:home.event, viewer:viewer.event }
}

test('every main channel is checked and registered on a supported platform', () => {
  const pc = fixture('win32').handlers, mac = fixture('darwin').handlers
  assert.deepEqual(new Set([...pc.keys(), ...mac.keys()]), new Set(Object.keys(requests)))
  assert.ok(!pc.has('viewer-exit-fullscreen') && mac.has('install-update') && mac.has('check-update'))
  assert.ok(accepts('check-update', ['github']))
  assert.ok(!accepts('check-update', ['https://example.org']))
  assert.ok(!accepts('install-update', ['installer.exe']))
})
test('malformed requests cannot mutate a device or clear a pending draft', async () => {
  const { handlers, entry, calls, home, viewer } = fixture('darwin')
  const device = { mode:'vnc', host:'localhost', port:5900, password:'', options:{ clipboard:'off' } }
  const connect = handlers.get('connect')
  assert.equal(accepts('connect', [{ ...device, aliasDefaults:{ clipboard:'off' } }]), true)
  assert.equal(accepts('connect', [{ ...device, aliasDefaults:{ clipboard:'unknown' } }]), false)
  for (const args of [[], [null], [device, 2], [{...device, port:0}], [{...device, savePassword:'true'}],
    [{...device, mode:'ard'}], [{...device, favorite:'false'}], [{...device, lastConnected:'now'}]]) {
    assert.ok((await connect(home, ...args)).error)
  }
  assert.equal(calls.length, 0)
  await connect(home, device)
  assert.deepEqual(calls, [{ ...device, name:device.host, username:'' }])
  await handlers.get('save-device')(home, { ...device, name:'Desk', username:'ignored', input:{}, transfer:{} })
  assert.deepEqual(calls[1], { ...device, name:'Desk', username:'' })
  const draft = handlers.get('viewer-draft')
  await draft(viewer, true)
  assert.ok((await draft(viewer, 'false')).error)
  assert.equal(entry.draft, true)
  await assert.rejects(draft(home, true), /无效窗口/)
  await assert.rejects(connect(viewer, device), /无效窗口/)
})
test('only the matching main frame and registered origin can dispatch a viewer request', async () => {
  const { handlers, viewer, entry } = fixture('darwin')
  const draft = handlers.get('viewer-draft')
  await assert.rejects(draft({ ...viewer, senderFrame:null }, true), /无效窗口/)
  await assert.rejects(draft({ ...viewer, senderFrame:{ ...viewer.senderFrame } }, true), /无效窗口/)
  viewer.senderFrame.url = 'http://127.0.0.1:23456/display/2'
  await assert.rejects(draft(viewer, true), /无效页面/)
  assert.equal(entry.draft, undefined)
  viewer.senderFrame.url = entry.c.engine.origin + '/display/2'
  assert.deepEqual(await draft(viewer, true), {})
  assert.equal(entry.draft, true)
})

test('checked settings, keyboard, status and transfer requests match the actual viewer', () => {
  for (const [channel, valid, invalid] of [
    ['settings', { autoPing:false }, { autoPing:true, unknown:true }],
    ['viewer-settings', { audio:true, zoom:'125' }, { audio:true, zoom:'0' }],
    ['viewer-input', normalizeInput({}), { mode:'office' }],
    ['viewer-status', { status:'waiting', detail:null }, { status:'pending' }],
    ['viewer-files', { type:'drop', files:['test'] }, { type:'drop', files:[true] }],
    ['viewer-files', { type:'drop', files:[] }, { type:'drop' }],
    ['viewer-files', { type:'dragOut',token:'a' }, { type:'dragOut',token:'a',files:['x'] }],
    ['viewer-files', { type:'dragEnd',token:'a',point:{x:-1,y:2} }, { type:'dragEnd',token:'a',point:{x:NaN,y:0} }],
    ['viewer-files', { type:'dragEnd',token:'a' }, { type:'dragEnd',token:'a',files:['x'] }],
    ['viewer-files', { type:'drop', files:['x'], point:{x:0,y:0.9} }, { type:'drop', files:['x'], point:{x:1,y:NaN} }],
    ['viewer-remote-copy', {since:Date.now(),menu:true}, {since:0,menu:false}],
    ['viewer-files', { type:'send' }, { type:'send', token:'selection' }],
    ['viewer-files', { type:'paste',token:'x',point:{x:0,y:0.35} }, { type:'paste',point:{x:-1,y:0.5} }],
    ['viewer-files', { type:'paste',point:{x:0.9,y:0.8} }, { type:'paste',point:{x:1,y:0} }],
    ['viewer-files', { type:'paste' }, { type:'paste', files:['test'] }],
    ['viewer-files', { type:'paste', token:'test' }, { type:'paste', token:1 }],
    ['viewer-files', { type:'cancel' }, { type:'unexpected' }],
    ['viewer-display', 2, 1]
  ]) {
    assert.equal(accepts(channel, [valid]), true, channel)
    assert.equal(accepts(channel, [invalid]), false, channel)
  }
})

test('IPC failures preserve application messages but not raw filesystem diagnostics', () => {
  const { failure } = require('../../electron/main/ipc/requests.ts')
  assert.deepEqual(failure('connect', Object.assign(Error('连接超时'), {code:'ETIMEDOUT'})),
    {code:'CONNECTION_TIMEOUT', error:'连接超时'})
  const full = failure('save-device', Object.assign(Error('open /local/data'), { syscall:'open', code:'ENOSPC' }))
  assert.equal(full.code, 'STORAGE_ERROR')
  assert.doesNotMatch(full.error, /local/)
  assert.equal(failure('viewer-files', Error('cancelled')).code, 'TRANSFER_FAILED')
  assert.equal(failure('snapshot', null).code, 'OPERATION_FAILED')
})

test('one copy shortcut starts the receive in main after switching away from the viewer',async () => {
  const { handlers, viewer, entry } = fixture('win32')
  const pressed = Date.now(), offer = Promise.withResolvers()
  let focused = true
  entry.c.options = {clipboard:'auto'}
  entry.files = {
    async inspectRemote(since) {
      assert.equal(since,pressed)
      assert.ok(focused)
      return offer.promise
    },
    async action(request) {
      assert.equal(focused,false)
      assert.deepEqual(request,{type:'copyRemote', token:'main-only'})
      return {message:'已复制到本机剪贴板'}
    }
  }
  const result = handlers.get('viewer-remote-copy')(viewer,{since:pressed,menu:false})
  focused = false
  offer.resolve({token:'main-only'})
  assert.deepEqual(await result,{message:'已复制到本机剪贴板'})
})
