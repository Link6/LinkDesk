const test = require('node:test')
const assert = require('node:assert/strict')
const window = require('../support/renderer.cjs')
const { act, createElement, Profiler } = require('react')
const { createRoot } = require('react-dom/client')
const { Home } = require('../../frontend/src/pages/Home.jsx')
const { planSubmission } = require('../../frontend/src/features/devices/deviceDraft.ts')

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function snapshot(name) {
  const device = { id: 'local', name, host: 'sample.invalid', port: 5900 }
  return {
    devices: [device], recent: [], preferences: {}, scenes: { default: { scene: 'default' } }, problem: '',
    sessions: [{ ...device, mode: 'ard', status: 'connected' }]
  }
}

function host(platform, state) {
  const devices = new Set()
  const notices = new Set()
  const focused = []
  const api = {
    platform,
    onUpdate: () => () => {},
    snapshot: async () => state,
    onDevices(listener) {
      devices.add(listener)
      return () => devices.delete(listener)
    },
    onNotice(listener) {
      notices.add(listener)
      return () => notices.delete(listener)
    },
    async focusViewer(id) {
      focused.push(id)
      return { error: '模拟窗口已关闭' }
    }
  }
  return { api, devices, notices, focused }
}

function mount(t, onRender) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    container.remove()
  })
  return {
    render: async (api) => act(async () => {
      const page = api ? createElement(Home, { api }) : null
      root.render(onRender && page ? createElement(Profiler, { id:'home', onRender }, page) : page)
    }),
    find: (selector) => container.querySelector(selector)
  }
}

test('Home renders, receives updates and routes commands through the injected API without a preload', async (t) => {
  assert.equal(window.desktop, undefined)
  const { render, find } = mount(t)
  const mac = host('darwin', snapshot('工作室'))
  await render(mac.api)
  assert.match(find('#list').textContent, /工作室/)
  assert.equal(find('#quick-host').getAttribute('aria-keyshortcuts'), 'Meta+L')
  assert.equal(mac.devices.size, 1)
  assert.equal(mac.notices.size, 1)

  await act(async () => {
    mac.devices.forEach((listener) => listener(snapshot('书房')))
    mac.notices.forEach((listener) => listener('列表有更新'))
  })
  assert.match(find('#list').textContent, /书房/)
  assert.equal(find('#notice').textContent, '列表有更新')
  await act(async () => find('.session').click())
  assert.deepEqual(mac.focused, ['local'])
  assert.equal(find('#notice').textContent, '模拟窗口已关闭')
  await render(null)
  assert.equal(mac.devices.size, 0)
  assert.equal(mac.notices.size, 0)
})

test('Mac shows background updates, manual checks, progress and completed installation', async t => {
  const { render, find } = mount(t)
  const mac = host('darwin', snapshot('工作室'))
  let update
  await render({
    ...mac.api,
    onUpdate(fn) { update = fn; return () => { update = null } },
    async checkUpdate(source) {
      assert.equal(source, 'github')
      return { available:'2.0.0', message:'新版' }
    },
    async installUpdate() { return { launched:true, message:'已安装' } }
  })
  assert.equal(find('#update-folder').hidden, true)
  assert.equal(find('#update-install').hidden, true)
  await act(async () => update({ available:'2.0.0', message:'有新版本' }))
  assert.equal(find('#update-install').hidden, false)
  await act(async () => find('#update-check').click())
  assert.equal(find('#update-status').textContent, '新版')
  await act(async () => update({ message:'50%' }))
  assert.equal(find('#update-status').textContent, '50%')
  await act(async () => find('#update-install').click())
  assert.equal(find('#update-install').hidden, true)
  assert.equal(find('#update-status').textContent, '已安装')
  await render(null)
  assert.equal(update, null)
})

test('replacing the API detaches its subscriptions, shortcuts and pending snapshot', async (t) => {
  const { render } = mount(t)
  const pending = Promise.withResolvers()
  const old = host('darwin', pending.promise)
  const current = host('win32', snapshot('新设备'))
  await render(old.api)
  document.querySelector('#quick-host').value = 'previous.example'
  await render(current.api)
  assert.equal(document.querySelector('#quick-host').value, '')
  await act(async () => pending.resolve(snapshot('旧设备')))
  assert.equal(old.devices.size, 0)
  assert.equal(old.notices.size, 0)
  assert.match(document.querySelector('#list').textContent, /新设备/)
  assert.equal(document.querySelector('#quick-host').getAttribute('aria-keyshortcuts'), 'Control+L')

  const shortcut = (modifier) => window.dispatchEvent(new window.KeyboardEvent('keydown', {
    code: 'Digit1', [modifier]: true, cancelable: true
  }))
  await act(async () => {
    shortcut('metaKey')
    shortcut('ctrlKey')
  })
  assert.deepEqual(old.focused, [])
  assert.deepEqual(current.focused, ['local'])
  await render(null)
  shortcut('ctrlKey')
  assert.deepEqual(current.focused, ['local'])
})

test('a reading expiring between rendering and scheduling still updates without another snapshot', async t => {
  const now = 100000
  t.mock.timers.enable({ apis:['Date', 'setTimeout'], now })
  const state = snapshot('最新测量')
  state.sessions[0].ping = { at:now - 89999, level:'slow', ms:214.6 }
  // Consume the last millisecond during commit, before the passive effect.
  const { render, find } = mount(t, () => {
    if (find('.session-ping')?.dataset.level === 'slow') t.mock.timers.setTime(now + 1)
  })
  await render(host('win32', state).api)
  assert.equal(Date.now(), now + 1)
  await act(async () => { t.mock.timers.tick(5) })
  assert.equal(find('.session-ping').dataset.level, 'stale')
  assert.match(find('.session-ping').textContent, /已过期/)
  await render(null)
})

test('a late ping failure after Home unmounts does not access a missing dialog', async (t) => {
  const { render, find } = mount(t)
  const pending = Promise.withResolvers()
  const old = host('win32', snapshot('旧设备'))
  const calls = []
  await render({
    ...old.api,
    testPing(id) {
      calls.push(id)
      return pending.promise
    }
  })
  await act(async () => find('#diag-sessions .ping-button').click())
  assert.deepEqual(calls, ['local'])
  await render(null)
  await act(async () => pending.resolve({ error: '模拟超时' }))
  assert.equal(find('#diagnostics'), null)
})

test('keyboard commands, editor dialogs and focus stay with the active Home instance', async (t) => {
  const dialogs = window.HTMLDialogElement.prototype
  if (!dialogs.showModal) {
    dialogs.showModal = function () { this.open = true }
    t.after(() => { delete dialogs.showModal })
  }
  const first = mount(t)
  const second = mount(t)
  const a = host('win32', snapshot('甲'))
  const b = host('win32', snapshot('乙'))
  const saves = []
  await first.render(a.api)
  await second.render({
    ...b.api,
    async saveDevice(device) {
      saves.push(device.host)
      return { error: '模拟保存失败' }
    }
  })
  const shortcut = code => act(async () => {
    document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', {
      code, ctrlKey: true, bubbles: true, cancelable: true
    }))
  })
  second.find('#quick-host').focus()
  await shortcut('Digit1')
  assert.deepEqual(a.focused, [])
  assert.deepEqual(b.focused, ['local'])
  await shortcut('KeyF')
  assert.equal(document.activeElement, second.find('#search'))
  await act(async () => second.find('#manual').click())
  assert.equal(first.find('#editor').open, false)
  assert.equal(second.find('#editor').open, true)
  assert.equal(document.activeElement, second.find('#host'))
  second.find('#host').value = 'second.invalid'
  second.find('#username').value = 'demo'
  await shortcut('KeyS')
  assert.deepEqual(saves, ['second.invalid'])
  assert.equal(second.find('#error').textContent, '模拟保存失败')
})

test('editor decisions keep save, connection and confirmation requests separate', () => {
  const draft = Object.freeze({ name: '书房', mode: 'ard', host: 'sample.invalid', port: 5900, username: 'demo' })
  const saved = { ...draft, id: 'saved', passwordSaved: true }
  const input = {
    selected: saved, previous: saved, saving: false, confirmed: false, useBackup: false,
    passwordStorage: true, typed: false, remember: false
  }
  const connect = planSubmission(draft, input)
  assert.equal(connect.action, 'connect')
  assert.equal(connect.device.useSavedPassword, true)
  assert.equal(connect.device.id, 'saved')
  const backup = planSubmission(draft, { ...input, useBackup: true })
  assert.equal(backup.device.useSavedPassword, false)

  const moved = { ...draft, host: 'moved.invalid' }
  assert.equal(planSubmission(moved, input).device.id, undefined)
  assert.equal(planSubmission(moved, { ...input, saving: true }).action, 'confirm')
  const save = planSubmission(moved, { ...input, saving: true, confirmed: true })
  assert.equal(save.action, 'saveDevice')
  assert.deepEqual(save.device, { ...moved, id: 'saved', manualAddress: true, confirmPasswordReset: true })
})
