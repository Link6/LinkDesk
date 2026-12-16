const test = require('node:test')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const { mockDesktop, samplePing } = require('../../frontend/preview/desktop.ts')
const { createDesktopClient } = require('../../frontend/src/services/client.ts')
const { desktopFeatures } = require('../../electron/main/connection/runtime.cjs')
const { normalizeInput } = require('../../shared/input/input-tools.js')
const { registerActions } = require('../../electron/main/ipc/register.ts')
const { requests } = require('../../electron/main/ipc/requests.ts')
const { fileDetails, validReply } = require('../../electron/main/ipc/replies.ts')

test('every action accepts only a matching result or a classified failure', async () => {
  const snapshot = await mockDesktop({ search:'', assign() {} }).snapshot()
  const ping = samplePing()
  const viewer = {
    ...snapshot.scenes.office, ...snapshot.active, platform:'win32', windows:true, secondary:false,
    input:normalizeInput({}), sessions:[{ id:'pc', host:'demo', name:'PC', mode:'rdp', status:'connected' }],
    transfer:{ cached:true, directory:'Downloads', method:'sftp' }
  }
  const samples = {
    snapshot, 'save-device':{ id:'pc', passwordSaved:false }, 'test-ping':{ ping }, wake:{ message:'ok' },
    'check-update':{ message:'ok', available:'1.2.3' }, 'install-update':{ message:'ok', launched:true },
    'viewer-init':viewer, 'viewer-time':{ ping }, 'viewer-mini':{ mini:true },
    'viewer-files':{ ...viewer.transfer, message:'ok' }, 'viewer-clipboard-files':{ token:'selection' }
  }
  for (const name of Object.keys(requests)) {
    assert.equal(validReply(name, samples[name] ?? {}), true, name)
    assert.equal(validReply(name, { error:'失败', code:'OPERATION_FAILED' }), true, name)
    for (const invalid of [null, [], new Date(), new Map(), { leaked:true }, { error:'失败' }, { error:'失败', code:'unknown' }]) {
      assert.equal(validReply(name, invalid), false, name)
    }
  }
  for (const [channel, value] of [
    ['snapshot', { ...snapshot, recent:[{ ...snapshot.recent[0], input:{} }] }],
    ['snapshot', { ...snapshot, preferences:{ ...snapshot.preferences, fullscreen:'no' } }],
    ['snapshot', { ...snapshot, scenes:{ ...snapshot.scenes, watch:{ ...snapshot.scenes.watch, clipboard:'bad' } } }],
    ['viewer-init', { ...viewer, input:{ bindings:[{ from:'x', to:[false] }] } }],
    ['viewer-init', { ...viewer, sessions:[{ ...viewer.sessions[0], status:'unknown' }] }],
    ['viewer-time', { ping:{ ...ping, samples:[{ at:1, ms:NaN, error:null }] } }],
    ['viewer-files', { directory:'unknown' }], ['viewer-mini', {}], ['save-device', { id:'pc' }]
  ]) assert.equal(validReply(channel, value), false, channel)
})

test('an invalid handler reply reaches neither the client nor diagnostics as raw data', async () => {
  const reports = []
  const handlers = new Map()
  const web = { mainFrame:{ url:pathToFileURL(__filename).href } }
  const event = { sender:web, senderFrame:web.mainFrame }
  registerActions({
    features:desktopFeatures('darwin'), home:{ isDestroyed:() => false, webContents:web }, page:__filename,
    windows:{}, sessions:{}, devices:{ snapshot:() => ({ private:'unpublished data' }) },
    report:(...args) => reports.push(args)
  }, { handle:(name, handler) => handlers.set(name, handler) })
  const client = createDesktopClient({ snapshot:() => handlers.get('snapshot')(event) })
  await assert.rejects(client.invoke('snapshot'), { code:'INVALID_RESPONSE', message:'操作结果无效，请重试。' })
  assert.deepEqual(reports, [['snapshot','INVALID_RESPONSE']])
})

test('file dialog replies allow only the public selection details', () => {
  const info = {
    name:'Desk', host:'example.invalid', mode:'vnc', username:'demo', port:22, files:['sample'], bytes:1,
    method:'sftp', folder:'', directory:'Downloads', cached:false, canRemember:true
  }
  assert.ok(fileDetails(info))
  assert.ok(!fileDetails({ ...info, files:[42] }))
  assert.ok(!fileDetails({ ...info, password:'unpublished' }))
})
