const test = require('node:test')
const assert = require('node:assert/strict')
const window = require('../support/renderer.cjs')
const { act, createElement } = require('react')
const { createRoot } = require('react-dom/client')
const { Home } = require('../../frontend/src/pages/Home.jsx')
const { accepts } = require('../../electron/main/ipc/requests.ts')
const { createDeviceOperations } = require('../../electron/main/application/device-operations.ts')
const { createDeviceService } = require('../../electron/main/application/device-service.ts')
const { createSessionManager } = require('../../electron/main/application/session-manager.ts')
const { readSettings } = require('../../electron/main/storage/profiles.cjs')

globalThis.IS_REACT_ACT_ENVIRONMENT = true
window.HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
window.HTMLDialogElement.prototype.close ??= function () { this.open = false }

// Exercise the form, IPC validator and session resolution together. Only the
// native connection, window and persistence are replaced for this round trip.
async function editor(t, options, tab) {
  const target = { host:'desk.example', port:5900, name:'Desk', mode:'ard', username:'demo' }
  const saved = { ...target, id:'saved', options }
  const store = {
    value: readSettings({ recent:[saved], preferences:{ autoPing:false } }),
    async change(fn) { Object.assign(this.value, fn(this.value)) },
    flush() {}
  }
  let live, virtualDisplay
  let publish = () => {}
  const operations = createDeviceOperations()
  const vault = { has:() => false, async prune() {}, flush() {} }
  const sessions = createSessionManager({
    operations, store, vault, home:{ isVisible:() => true }, publishDevices:() => devices.update(),
    connection:{
      async prepare(_, device, _signal, useVirtualDisplay) {
        virtualDisplay = useVirtualDisplay
        const { promise:closed, resolve:stop } = Promise.withResolvers()
        return { device, engine:{ closed, stop } }
      },
      openFiles:() => ({ retire() {} })
    },
    windows:{
      async open(c, closed) {
        live = c
        return { win:{ isDestroyed:() => false, close:() => closed(c) } }
      },
      async show() {}, broadcast() {}, retire() {}, focus() {}, stopTransfers() {}
    }
  })
  const devices = createDeviceService({ operations, store, vault, sessions, notify:(_, state) => publish(state) })
  devices.discovered({ devices:[{ ...target, id:'nearby' }], problem:'' })
  const api = {
    platform:'win32', snapshot:devices.snapshot, onNotice:() => () => {}, onUpdate:() => () => {},
    onDevices(listener) { publish = listener; return () => { publish = () => {} } },
    async connect(request) {
      assert.ok(accepts('connect', [request]))
      await sessions.deviceAction(request)
    }
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  t.after(async () => {
    await act(async () => root.unmount())
    container.remove()
    await sessions.shutdown()
  })
  const field = id => container.querySelector('#' + id)
  const open = () => act(async () => container.querySelector('#list .row').click())
  await act(async () => root.render(createElement(Home, { api })))
  await act(async () => field(tab).click())
  await open()
  return {
    field, store,
    virtualDisplay: () => virtualDisplay,
    select: (id, value) => act(async () => {
      field(id).value = value
      field(id).dispatchEvent(new window.Event('change', { bubbles:true }))
    }),
    async connect() {
      field('password').value = 'example'
      await act(async () => field('submit').click())
      assert.equal(field('editor').open, false, field('error').textContent)
      assert.equal(live.id, saved.id)
      return live.options
    },
    async reopen() {
      await act(async () => live.win.close())
      await open()
    }
  }
}

test('ordinary Mac sharing defaults to a virtual screen and remembers an explicit opt-out', async t => {
  const { field, store, connect, reopen, virtualDisplay } = await editor(t, {}, 'recent')
  const checkbox = () => field('device-virtualDisplay')
  assert.equal(checkbox().checked, true)
  await connect()
  assert.equal(virtualDisplay(), true)
  await reopen()
  await act(async () => checkbox().click())
  assert.equal(checkbox().checked, false)
  await connect()
  assert.equal(virtualDisplay(), false)
  assert.equal(store.value.recent[0].options.virtualDisplay, false)
  await reopen()
  assert.equal(checkbox().checked, false)
})

test('a discovery alias can explicitly disable clipboard even when off is the scene default', async t => {
  const saved = { scene:'coding', clipboard:'auto' }
  const { field, select, connect, store } = await editor(t, saved, 'near')
  await select('scene', 'watch')
  await select('clipboard', 'manual')
  await select('clipboard', 'off')
  assert.equal(field('clipboard').value, 'off')
  assert.equal((await connect()).clipboard, 'off')
  assert.deepEqual(store.value.recent[0].options, saved)
})

test('a discovery alias leaves untouched saved clipboard settings in force', async t => {
  const saved = { scene:'coding', clipboard:'off' }
  const { select, connect, store } = await editor(t, saved, 'near')
  await select('scene', 'office')
  assert.equal((await connect()).clipboard, 'off')
  assert.deepEqual(store.value.recent[0].options, saved)
})

test('switching scenes or resetting an alias clears edits from the previous scene', async t => {
  const saved = { scene:'coding', clipboard:'off' }
  const { field, select, connect, reopen, store } = await editor(t, saved, 'near')
  await select('clipboard', 'manual')
  await select('scene', 'office')
  assert.equal((await connect()).clipboard, 'off')
  await reopen()
  await select('clipboard', 'manual')
  await act(async () => field('reset-options').click())
  const live = await connect()
  assert.equal(live.clipboard, 'off')
  assert.equal(live.scene, 'coding')
  assert.deepEqual(store.value.recent[0].options, saved)
})

test('a saved smartKeys override survives connecting and reopening the Windows ARD editor', async t => {
  const { field, connect, reopen } = await editor(t, { smartKeys:false }, 'recent')
  const shown = field('keyMode').value
  const live = await connect()
  await reopen()
  assert.deepEqual([shown, live.keyMode, field('keyMode').value], ['native', 'native', 'native'])
})

test('a maximized watch device opens and reopens with mini mode disabled', async t => {
  const { field, connect, reopen } = await editor(t, { scene:'watch', fullscreen:true }, 'recent')
  const shown = () => [field('device-fullscreen').checked, field('device-mini').checked]
  const initial = shown()
  const live = await connect()
  await reopen()
  assert.deepEqual([initial, [live.fullscreen, live.mini], shown()], [[true, false], [true, false], [true, false]])
})

test('changing quality retains explicit keyboard settings across global preference changes', async t => {
  const { connect, reopen, select, field, store } = await editor(t, { smartKeys:true }, 'recent')
  await select('quality', 'sharp')
  await connect()
  store.value.preferences.smartKeys = false
  await reopen()
  assert.equal(field('quality').value, 'sharp')
  assert.equal(field('keyMode').value, 'office')
  assert.equal((await connect()).keyMode, 'office')
})

test('choosing the default keyboard mode replaces the legacy smartKeys override', async t => {
  const { connect, select, store } = await editor(t, { smartKeys:false, zoom:'125' }, 'recent')
  await select('keyMode', 'office')
  assert.equal((await connect()).keyMode, 'office')
  assert.deepEqual(store.value.recent[0].options, { zoom:'125' })
})

test('resetting the editor explicitly clears a saved keyboard override', async t => {
  const { connect, field, store } = await editor(t, { smartKeys:false }, 'recent')
  await act(async () => field('reset-options').click())
  assert.equal((await connect()).keyMode, 'office')
  assert.equal(store.value.recent[0].options, undefined)
})
