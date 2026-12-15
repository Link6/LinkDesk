const test = require('node:test')
const assert = require('node:assert/strict')
const window = require('../support/renderer.cjs')
const { act, createElement } = require('react')
const { createRoot } = require('react-dom/client')
const { Home } = require('../../frontend/src/pages/Home.jsx')
const { planSubmission } = require('../../frontend/src/features/devices/deviceDraft.ts')

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function snapshot(name) {
  const device = { id: 'local', name, host: 'sample.invalid', port: 5900 }
  return {
    devices: [device], recent: [], preferences: {}, scenes: { default: {} }, problem: '',
    sessions: [{ ...device, mode: 'ard', status: 'connected' }]
  }
}

function host(platform, state) {
  const devices = new Set()
  const notices = new Set()
  const focused = []
  const api = {
    platform,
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

function mount(t) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    container.remove()
  })
  return async (api) => act(async () => root.render(api ? createElement(Home, { api }) : null))
}

test('Home renders, receives updates and routes commands through the injected API without a preload', async (t) => {
  assert.equal(window.desktop, undefined)
  const render = mount(t)
  const mac = host('darwin', snapshot('工作室'))
  await render(mac.api)
  const find = (selector) => document.querySelector(selector)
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

test('replacing the API detaches its subscriptions, shortcuts and pending snapshot', async (t) => {
  const render = mount(t)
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
