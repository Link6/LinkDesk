const test = require('node:test')
const assert = require('node:assert/strict')
const { setImmediate: tick } = require('node:timers/promises')
const { JSDOM } = require('jsdom')
const { buildSync } = require('esbuild')
const { browser } = require('../../frontend/scripts/build.cjs')

// Bundle the same browser controls as the preload, without Electron, a
// gateway, an input surface, or a shim for any of their globals.
const bundle = buildSync({
  ...browser,
  entryPoints: [require.resolve('../../frontend/src/viewer/mountViewer.js')],
  globalName: 'Viewer',
  loader: { '.css': 'text', '.svg': 'dataurl' },
  write: false
}).outputFiles[0].text

const connected = { connected: true, blocked: false, phase: 'connected', canAudio: true, fps: 30 }
function mount(t, overrides = {}, configOverrides = {}) {
  const { window } = new JSDOM('<div id="controls"></div>', { runScripts: 'outside-only' })
  const root = window.document.querySelector('#controls').attachShadow({ mode: 'open' })
  const calls = []
  const config = {
    id: 'demo', name: '演示', mode: 'ard', host: 'example.invalid', platform: 'win32', windows: true,
    zoom: 'fit', glass: 'clear', quality: 'auto', clipboard: 'manual', smartKeys: true, keyMode: 'office',
    ...configOverrides
  }
  const api = {
    async command(action, payload) {
      calls.push([action, payload])
      return { ok: true }
    },
    async save(patch) {
      viewer.preferences(patch)
      return {}
    },
    async setMini(mini) { return { mini } },
    async setSmart(smartKeys) {
      viewer.preferences({ smartKeys })
      return {}
    },
    async exitFullscreen() { viewer.fullscreen(false); return {} },
    switchSession: id => calls.push(['switch', id]),
    close: () => calls.push(['close']),
    onDraft: pending => calls.push(['draft', pending]),
    ...overrides
  }
  const { mountViewer } = window.eval(bundle + '\nViewer')
  const viewer = mountViewer(root, config, api)
  t.after(() => { viewer.dispose(); window.close() })
  const ui = id => root.getElementById(id)
  const change = (id, value) => {
    ui(id).value = value
    ui(id).dispatchEvent(new window.Event('change', { bubbles: true }))
  }
  return { window, viewer, root, ui, calls, change }
}

test('synthetic drops and mouse gestures cannot initiate external file transfers',async t => {
  const requests = []
  const { window, viewer } = mount(t,{ filePath:()=>'local',files:async r => { requests.push(r); return {} } })
  viewer.render(connected)
  for (const type of ['pointerdown','pointermove','pointerup','mousedown','mousemove','mouseout','drop']) {
    window.dispatchEvent(new window.MouseEvent(type,{buttons:1,clientX:-1}))
  }
  await tick()
  assert.deepEqual(requests,[])
})

test('toolbar actions use the supplied host, with input availability separate from session status', async t => {
  const { viewer, ui, root, calls } = mount(t)
  assert.equal(ui('full').disabled, true)
  viewer.render({ ...connected, blocked: true })
  assert.equal(ui('state').textContent, '已连接')
  assert.equal(ui('input-tools').disabled, true)
  viewer.render(connected)
  // The host uses layout values and actions, so renaming DOM ids is harmless.
  for (const name of ['full', 'caption', 'keys', 'bar']) ui(name).id = 'changed-' + name
  const full = ui('changed-full')
  full.click()
  assert.equal(calls.at(-1)[0], 'fullscreen')
  viewer.fullscreen(true)
  assert.equal(ui('mini').disabled, true)
  full.click()
  assert.equal(ui('changed-caption').hidden, false)
  assert.equal(viewer.measure().barVisible, true)
  ui('mini').click()
  await tick()
  assert.ok(root.host.hasAttribute('data-guarded'))
  ui('mini-lock').click()
  assert.ok(!root.host.hasAttribute('data-guarded'))
  ui('mini').click()
  await tick()
  ui('smart').click()
  assert.equal(ui('smart').getAttribute('aria-pressed'), 'false')
  ui('collapse').click()
  assert.equal(viewer.measure().barVisible, false)
  ui('handle').click()
  assert.equal(viewer.measure().barVisible, true)
  ui('disconnect').click()
  assert.deepEqual(calls.at(-1), ['close'])
})

test('virtual screen resolution starts at the recommendation and permits switching from the toolbar', async t => {
  const saved = []
  const { viewer, ui, change, calls } = mount(t, {
    async save(patch) { saved.push(patch.resolution); return {} }
  }, { virtualDisplay: true })
  const resolution = { selection: 'auto', recommended: '1440x900', options: ['1440x900', '1920x1080'] }
  const state = { ...connected, width: 2880, height: 1800, resolution }
  assert.ok(ui('resolution').disabled)
  viewer.render(state)
  ui('resolution').click()
  assert.equal(ui('resolution-size').value, 'auto')
  assert.match(ui('resolution-size').selectedOptions[0].textContent, /推荐 · 1440×900/)
  assert.equal(ui('resolution-size').querySelector('[value="2560x1440"]'), null)
  assert.match(ui('resolution-panel').textContent, /2880×1800/)
  change('resolution-size', '1920x1080')
  assert.equal(calls.at(-1)[0], 'resolution')
  assert.equal(calls.at(-1)[1].value, '1920x1080')
  viewer.render({ ...state, resolution: { ...resolution, selection: '1920x1080' }, width: 3840, height: 2160 })
  await tick()
  assert.equal(ui('resolution-size').value, '1920x1080')
  assert.deepEqual(saved, ['1920x1080'])
  assert.match(ui('resolution-panel').textContent, /3840×2160/)
})

test('a rejected resolution switch leaves the saved device preference alone', async t => {
  const saved = []
  const { viewer, ui, change } = mount(t, {
    async command() { return { ok:false, error:'切换失败' } },
    async save(patch) { saved.push(patch); return {} }
  }, { virtualDisplay:true })
  viewer.render({ ...connected, resolution:{ selection:'auto', recommended:'1440x900', options:['1440x900'] } })
  ui('resolution').click()
  change('resolution-size', '1440x900')
  await tick()
  assert.equal(ui('resolution-size').value, 'auto')
  assert.deepEqual(saved, [])
})

test('panels receive host preferences, switch sessions and route clipboard actions through the supplied API', async t => {
  const { window, viewer, root, ui, calls, change } = mount(t, {
    clipboard: { readText: async () => '本地文字' }
  })
  viewer.render(connected)
  ui('tools').click()
  assert.equal(root.activeElement, ui('dismiss'))
  change('zoom', '150')
  change('glass', 'contrast')
  change('quality', 'sharp')
  assert.equal(ui('fit').textContent, '150%')
  assert.equal(root.host.dataset.glass, 'contrast')
  viewer.preferences({ glass: 'frosted' })
  assert.equal(ui('glass').value, 'frosted')
  ui('sound').click()
  assert.equal(calls.at(-1)[0], 'audio')
  assert.equal(calls.at(-1)[1].enabled, true)
  root.querySelector('[data-page=share]').click()
  ui('send-local').click()
  await tick()
  assert.equal(calls.at(-1)[0], 'sendText')
  assert.equal(calls.at(-1)[1].text, '本地文字')
  change('clipboard', 'off')
  await tick()
  assert.equal(ui('send-local').disabled, true)
  ui('dismiss').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  assert.ok(ui('sheet').hidden)
  viewer.sessions([{ id: 'other', name: '另一台', status: 'connected' }])
  ui('tabs').click()
  root.querySelector('#list button').click()
  assert.deepEqual(calls.at(-1), ['switch', 'other'])
  assert.ok(ui('sheet').hidden)
})

test('both transfer views show a rolling speed across file boundaries, stalls and the next task', async t => {
  let now = 0, file = Promise.withResolvers()
  const { viewer, ui, window } = mount(t,{ files: () => file.promise })
  t.mock.method(window.performance,'now',() => now)
  viewer.render(connected)
  const report = (index,bytes) => viewer.progress({name:'文件'.repeat(80),index,count:2,bytes,total:1048576})
  const check = expected => {
    for (const id of ['file-state','transfer-strip'])
      assert.equal(ui(id).querySelector('.transfer-speed').textContent,expected)
  }
  const upload = viewer.tools.dropFiles(['folder'],{x:0.5,y:0.5})
  report(0,0)
  check('计算中…')
  now = 500
  report(0,1048576)
  report(0,1048576)
  check('2.0 MB/s')
  now = 1000
  report(1,524288)
  check('1.5 MB/s')
  assert.equal(ui('transfer-strip').querySelector('.transfer-percent').textContent,'75%')
  assert.equal(ui('transfer-strip').hidden,false)
  viewer.tools.actions.selectPage('share')
  assert.equal(ui('transfer-strip').hidden,true)
  now = 2600
  viewer.tools.tick()
  check('0 B/s')
  file.resolve({ message:'已取消' })
  await upload
  assert.equal(ui('file-state').textContent,'已取消')
  assert.ok(!ui('transfer-strip').querySelector('.transfer-speed'))
  file = Promise.withResolvers()
  const download = viewer.tools.dragOut('token')
  report(0,0)
  check('计算中…')
  now += 500
  report(0,16384)
  check('32.0 KB/s')
  file.resolve({message:'已保存'})
  await download
  assert.equal(ui('file-state').textContent,'已保存')
})

test('transfer sizes and ETA use batch bytes, including uneven files and stalled transfers', async t => {
  let now = 0
  const pending = Promise.withResolvers()
  const { viewer, ui, window } = mount(t, { files: () => pending.promise })
  t.mock.method(window.performance,'now',() => now)
  viewer.render(connected)
  const job = viewer.tools.dropFiles(['folder'],{x:0.5,y:0.5})
  const mb = 1024 * 1024
  const report = (index,bytes) => viewer.progress({
    name:'long'.repeat(80), index, count:2, bytes:bytes*mb, total:(index ? 9 : 1)*mb, batchTotal:10*mb
  })
  function check(size,eta,percent) {
    for (const id of ['file-state','transfer-strip']) {
      const read = kind => ui(id).querySelector('.transfer-'+kind).textContent
      assert.equal(read('size'),'已传 '+size)
      assert.equal(read('eta'),'预计剩余 '+eta)
      assert.equal(read('percent'),percent)
    }
  }
  report(0,0)
  check('0 B / 10 MB','—','0%')
  now += 1000
  report(0,1)
  report(0,1)
  check('1 MB / 10 MB','9 秒','10%')
  now += 500
  report(1,0.5)
  check('1.5 MB / 10 MB','9 秒','15%')
  assert.equal(ui('progress').value,0.15)
  now += 2000
  viewer.tools.tick()
  check('1.5 MB / 10 MB','—','15%')
  now += 500
  report(1,9)
  check('10 MB / 10 MB','0 秒','100%')
  pending.resolve({message:'已完成'})
  await job
  assert.ok(!ui('file-state').querySelector('.transfer-details'))
})

test('a Mac transfer waits for a known total and rounds remaining time up to seconds or minutes', async t => {
  let now = 0
  const pending = Promise.withResolvers()
  const { viewer, ui, window } = mount(t,{ files: () => pending.promise })
  t.mock.method(window.performance,'now',() => now)
  viewer.render(connected)
  const job = viewer.tools.dragOut('a')
  const read = kind => ui('transfer-strip').querySelector('.transfer-'+kind).textContent
  const report = (bytes,batchTotal) => viewer.progress({name:'资料',index:0,count:1,bytes,total:batchTotal||0,batchTotal})
  report(0,null)
  now += 1000
  report(1024,null)
  assert.equal(read('size'),'已传 1 KB / 大小未知')
  assert.equal(read('eta'),'预计剩余 —')
  assert.equal(read('percent'),'—')
  assert.ok(!ui('progress').hasAttribute('value'))
  report(1024,3662*1024)
  assert.equal(read('eta'),'预计剩余 1 小时 2 分')
  now += 500
  report(1536,63*1024)
  assert.equal(read('eta'),'预计剩余 1 分 2 秒')
  report(63*1024-1,63*1024)
  assert.equal(read('percent'),'99%')
  assert.equal(read('eta'),'预计剩余 1 秒')
  pending.resolve({message:'已保存'})
  await job
})

test('viewer handles health, progress and late transfer notifications without IPC', async t => {
  const file = Promise.withResolvers()
  const { viewer, ui } = mount(t, {
    files: request => { assert.equal(request.type, 'send'); return file.promise },
    time: async () => ({ ping: { at: Date.now(), level: 'good', ms: 18, samples: [] } })
  })
  viewer.render(connected)
  ui('ping').click()
  ui('timing').click()
  await tick()
  assert.equal(ui('net-ms').textContent, '18')
  ui('hud-toggle').click()
  assert.equal(ui('health-hud').hidden, false)
  ui('dismiss').click()
  ui('send-files').click()
  viewer.progress({ name: 'demo', index: 0, count: 1, bytes: 1, total: 2 })
  assert.equal(ui('progress').value, 0.5)
  file.resolve({ message: '已完成' })
  await tick()
  viewer.progress({ name: 'demo', index: 0, count: 1, bytes: 2, total: 2 })
  assert.equal(ui('file-state').textContent, '已完成')
  assert.ok(ui('transfer-strip').hidden)
  viewer.render({ phase: 'failed', status: 'failed', connected: false, blocked: true })
  assert.ok(ui('health-hud').hidden)
  assert.ok(!ui('retry').hidden)
})

test('virtual keyboard and input panel share the same host and can unmount during an action', async t => {
  const pending = Promise.withResolvers()
  const { viewer, ui, root, calls, window } = mount(t, { setMini: () => pending.promise })
  viewer.render(connected)
  ui('keyboard').click()
  assert.equal(ui('keys').hidden, false)
  ui('keys').querySelector('[data-code=KeyC]').click()
  assert.equal(calls.at(-1)[0], 'combo')
  ui('input-tools').click()
  assert.ok(ui('keys').hidden)
  assert.equal(ui('input-tools').getAttribute('aria-expanded'), 'true')
  ui('input-tab-text').click()
  ui('input-draft').value = '草稿'
  ui('input-draft').dispatchEvent(new window.Event('input'))
  assert.deepEqual(calls.at(-1), ['draft', true])
  ui('mini').click()
  viewer.dispose()
  pending.resolve({ mini: true })
  await tick()
  assert.equal(root.childElementCount, 0)
  assert.equal(root.host.hasAttribute('data-mini'), false)
})

test('a late text confirmation cannot change draft status after viewer disposal', async t => {
  const pending = Promise.withResolvers()
  const { viewer, ui, calls, window } = mount(t, { command: () => pending.promise })
  viewer.render(connected)
  ui('input-tools').click()
  ui('input-tab-text').click()
  ui('input-draft').value = '测试文字'
  ui('input-draft').dispatchEvent(new window.Event('input'))
  ui('input-submit').click()
  assert.ok(ui('input-submit').disabled)
  viewer.dispose()
  pending.resolve({ ok: true })
  await tick()
  assert.deepEqual(calls.filter(([action]) => action === 'draft'), [['draft', true]])
})

test('clipboard changes reach the engine once, after the host saves and broadcasts the preference', async t => {
  const save = Promise.withResolvers()
  const { viewer, ui, calls, change } = mount(t, { save: () => save.promise })
  viewer.render(connected)
  change('clipboard', 'auto')
  assert.equal(calls.length, 0)
  save.resolve({ error: '未保存' })
  await tick()
  assert.equal(ui('clipboard').value, 'manual')
  assert.equal(ui('toast').textContent, '未保存')
  assert.equal(calls.length, 0)

  viewer.preferences({ clipboard: 'off' })
  viewer.preferences({ clipboard: 'off' })
  await tick()
  assert.deepEqual(calls.map(([action, payload]) => [action, payload.mode]), [['clipboard', 'off']])
  assert.equal(ui('clipboard').value, 'off')
  assert.ok(ui('send-local').disabled)
})

test('a rejected clipboard command keeps the last working mode visible', async t => {
  const { viewer, ui, change } = mount(t, {
    command: async () => ({ ok: false, error: '切换失败' })
  })
  viewer.render(connected)
  change('clipboard', 'off')
  await tick()
  assert.equal(ui('clipboard').value, 'manual')
  assert.match(ui('toast').textContent, /切换失败/)
  assert.equal(ui('send-local').disabled, false)
})

test('disposed viewers cannot continue clipboard transfers or persist delayed audio changes', async t => {
  const local = Promise.withResolvers()
  const remote = Promise.withResolvers()
  const audio = Promise.withResolvers()
  const effects = []
  const { viewer, ui, window } = mount(t, {
    command: async action => {
      if (action === 'copyText') return remote.promise
      if (action === 'audio') return audio.promise
      effects.push(action)
      return { ok: true }
    },
    save: async () => { effects.push('save'); return {} },
    clipboard: { readText: () => local.promise, writeText: async () => { effects.push('writeText') } },
    onDraft: () => effects.push('draft')
  })
  viewer.render(connected)
  ui('send-local').click()
  ui('read-remote').click()
  ui('sound').click()
  const draft = ui('input-draft')
  viewer.dispose()
  draft.value = 'old'
  draft.dispatchEvent(new window.Event('input'))
  local.resolve('示例')
  remote.resolve({ ok: true, text: '示例' })
  audio.resolve({ ok: true })
  await tick()
  assert.deepEqual(effects, [])
})

test('a pending clipboard read cannot forward text after sync is disabled', async t => {
  const local = Promise.withResolvers()
  const { viewer, ui, calls } = mount(t, { clipboard: { readText: () => local.promise } })
  viewer.render(connected)
  ui('send-local').click()
  viewer.preferences({ clipboard: 'off' })
  await tick()
  local.resolve('示例')
  await tick()
  assert.deepEqual(calls.map(([action]) => action), ['clipboard'])
})

test('a clipboard read belongs to one continuous connection and mode', async t => {
  const local = Promise.withResolvers()
  const { viewer, ui, calls } = mount(t, { clipboard: { readText: () => local.promise } })
  viewer.render(connected)
  ui('send-local').click()
  viewer.render({ phase: 'reconnecting', connected: false, blocked: true })
  viewer.render(connected)
  ui('send-local').click()
  viewer.preferences({ clipboard: 'off' })
  await tick()
  viewer.preferences({ clipboard: 'manual' })
  await tick()
  local.resolve('旧请求')
  await tick()
  assert.deepEqual(calls.map(([action]) => action), ['clipboard', 'clipboard'])
})

test('a late engine state reconciles a lost clipboard confirmation without sending another command', async t => {
  const sent = []
  const { viewer, ui, change } = mount(t, {
    command: async action => { sent.push(action); return { ok: false, error: '未响应' } }
  })
  viewer.render(connected)
  change('clipboard', 'off')
  await tick()
  assert.equal(ui('clipboard').value, 'manual')
  viewer.render({ ...connected, clipboard: 'off' })
  assert.deepEqual(sent, ['clipboard'])
  assert.equal(ui('clipboard').value, 'off')
  assert.equal(ui('send-local').disabled, true)
})

test('retrieve remote files is offered only on supported primary sessions and respects clipboard off',async t=>{
  for (const mode of ['ard','ard-high-performance','rdp','vnc']) {
    const received = []
    const {viewer,root} = mount(t,{files:async request => {received.push(request.type); return {}}},{mode})
    viewer.render(connected)
    const button = root.querySelector('[data-file=copyRemote]')
    if (mode === 'vnc') { assert.equal(button,null); continue }
    button.click()
    await tick()
    assert.deepEqual(received,['copyRemote'])
    viewer.preferences({clipboard:'off'})
    await tick()
    assert.equal(button.disabled,true)
  }
  assert.equal(mount(t,{}, {secondary:true}).root.querySelector('[data-file=copyRemote]'),null)
})
