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
function mount(t, overrides = {}) {
  const { window } = new JSDOM('<div id="controls"></div>', { runScripts: 'outside-only' })
  const root = window.document.querySelector('#controls').attachShadow({ mode: 'open' })
  const calls = []
  const config = {
    id: 'demo', name: '演示', mode: 'ard', host: 'example.invalid', platform: 'win32', windows: true,
    zoom: 'fit', glass: 'clear', quality: 'auto', clipboard: 'manual', smartKeys: true, keyMode: 'office'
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
