const test = require('node:test')
const assert = require('node:assert/strict')
const { KeyboardEvent } = require('../support/renderer.cjs')
const { act, createElement } = require('react')
const { createRoot } = require('react-dom/client')
const { FileDialog } = require('../../frontend/src/pages/FileDialog.jsx')

global.IS_REACT_ACT_ENVIRONMENT = true

const details = {
  name: '测试电脑', host: 'studio.example', mode: 'ard', files: ['文档.txt'], bytes: 100,
  method: 'sftp', username: 'demo', port: 22, directory: 'Desktop', canRemember: true, cached: true, folder: ''
}

async function mount(t, overrides = {}) {
  const answers = []
  const api = {
    details: async () => details,
    choose: async () => '/chosen',
    answer: value => answers.push(value),
    ...overrides
  }
  const host = document.createElement('section')
  document.body.append(host)
  const root = createRoot(host)
  const dispose = async () => {
    if (!host.isConnected) return
    await act(async () => root.unmount())
    host.remove()
  }
  t.after(dispose)
  const render = (next, onReady) => act(async () => root.render(createElement(FileDialog, { api: next, onReady })))
  await render(api)
  const get = id => host.querySelector('#' + id)
  return { api, get, answers, dispose, render, click: id => act(async () => get(id).click()) }
}

test('the file dialog uses the supplied API and its own controls without a global bridge', async t => {
  assert.equal(window.fileDialog, undefined)
  const unrelated = document.createElement('input')
  unrelated.id = 'username'
  document.body.append(unrelated)
  t.after(() => unrelated.remove())
  const { get, answers, click } = await mount(t)
  assert.equal(get('files').textContent, '文档.txt')
  assert.equal(document.activeElement, get('send'))
  await click('send')
  await click('cancel')
  assert.deepEqual(answers, [
    { method: 'sftp', username: 'demo', port: 22, directory: 'Desktop', password: '', remember: true }
  ])
})

test('confirming a shared folder leaves the path with the host', async t => {
  const { get, answers, click } = await mount(t, { details: async () => ({ ...details, method: 'shared' }) })
  assert.equal(get('send').disabled, true)
  await click('choose')
  assert.equal(get('folder').textContent, '/chosen')
  await click('send')
  assert.deepEqual(answers, [{ method: 'shared' }])
})

test('disposing the dialog releases escape and ignores pending details', async t => {
  const pending = Promise.withResolvers()
  const { answers, dispose } = await mount(t, { details: () => pending.promise })
  await dispose()
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  pending.resolve(null)
  await pending.promise
  assert.deepEqual(answers, [])
})

test('replacing the file host clears previous inputs before loading the next prompt', async t => {
  const next = Promise.withResolvers()
  const { get, render } = await mount(t)
  get('username').value = 'first'
  await render({ details: () => next.promise, answer: assert.fail })
  assert.equal(get('send').disabled, true)
  assert.equal(get('username').value, '')
  await act(async () => next.resolve({ ...details, username: 'second' }))
  assert.equal(get('username').value, 'second')
})

test('changing an inline onReady callback does not reclaim focus or repeat readiness', async t => {
  const { get, render, api } = await mount(t)
  // A parent may recreate the callback on every state update.
  const next = { ...api }
  let ready = 0
  await render(next, () => { ready++ })
  get('username').focus()
  await render(next, () => { ready++ })
  assert.equal(ready, 1)
  assert.equal(document.activeElement, get('username'))
})

test('Escape only cancels the focused file prompt', async t => {
  const first = await mount(t)
  const second = await mount(t)
  second.get('username').focus()
  await act(async () => {
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  assert.deepEqual(first.answers, [])
  assert.deepEqual(second.answers, [null])
})
