const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { setImmediate: nextTurn } = require('node:timers/promises')
const { transferSession } = require('../../electron/main/files/transfer.ts')
const { createWindowManager } = require('../../electron/main/windows/window-manager.cjs')

async function fixture(response = 0) {
  const reviews = [], closed = []
  const picker = Promise.withResolvers()
  let id = 0, handoffs = 0
  class BrowserWindow extends EventEmitter {
    constructor({ webPreferences }) {
      super()
      this.webContents = Object.assign(new EventEmitter(), {
        id:++id, session:webPreferences.session, setWindowOpenHandler() {}, focus() {},
        isCrashed:() => !!this.crashed, send:channel => this.emit(channel)
      })
    }
    async loadURL() {}
    getBounds() { return {} }
    show() {}
    focus() {}
    isMinimized() { return false }
    isDestroyed() { return !!this.destroyed }
    crash() { this.crashed = true; this.webContents.emit('render-process-gone') }
    close() {
      let cancelled = false
      this.emit('close', { preventDefault() { cancelled = true } })
      if (!cancelled) this.destroy()
    }
    destroy() { this.destroyed = true; this.emit('closed') }
  }
  const windows = createWindowManager({ notify() {}, isQuitting:() => false }, {
    BrowserWindow,
    screen: { getDisplayMatching:() => ({ id:1 }), getAllDisplays:() => [{ id:1 }] },
    session: { fromPartition:() => ({
      cookies:{ async set({ value }) { assert.equal(value, 'fixture') } },
      webRequest:{ onBeforeRequest() {} }
    }) },
    dialog: {
      showOpenDialog:() => picker.promise,
      async showMessageBox(win, options) { reviews.push({ win, detail:options.detail }); return { response } }
    }
  })
  const active = { name:'fixture', mode:'vnc', host:'fixture.invalid' }
  const fileSession = transferSession(active, null, assert.fail)
  const c = { active, fileSession, engine:{ origin:'http://127.0.0.1:31000', takeCookie() { handoffs++; return 'fixture' } } }
  const primary = await windows.open(c, owner => {
    closed.push(windows.hasViewers())
    owner.fileSession.retire()
    windows.retire(owner)
  })
  await windows.secondDisplay(c)
  assert.equal(handoffs, 1)
  return { windows, primary, secondary:windows.get(id), reviews, closed, picker, fileSession }
}

test('a second display has its own window and actions but does not take primary ownership', async () => {
  const { windows, primary, secondary, closed } = await fixture()
  assert.equal(secondary.c, primary.c)
  assert.notEqual(secondary.files, primary.files)
  assert.equal(secondary.win.webContents.session, primary.win.webContents.session)
  assert.equal(windows.get(primary.win.webContents.id), primary)
  secondary.win.close()
  assert.equal(windows.get(secondary.win.webContents.id), undefined)
  assert.equal(primary.win.isDestroyed(), false)
  assert.deepEqual(closed, [])
  primary.win.close()
  assert.deepEqual(closed, [false])
})

test('a crashed primary releases its session while the other display protects its own draft', async () => {
  const { windows, primary, secondary, reviews, closed } = await fixture()
  secondary.draft = true
  primary.win.crash()
  await nextTurn()
  assert.equal(reviews.length, 1)
  assert.equal(reviews[0].win, secondary.win)
  assert.match(reviews[0].detail, /草稿/)
  assert.equal(secondary.retired, true)
  assert.equal(windows.unfinished(), true)
  assert.deepEqual(closed, [true])
  secondary.draft = false
  secondary.win.close()
  assert.deepEqual(closed, [true, false])
  assert.equal(windows.hasViewers(), false)
})

test('a secondary file operation can finish after an unexpected primary close', async () => {
  const { windows, primary, secondary, reviews, picker, fileSession } = await fixture()
  const task = windows.fileAction(secondary, { type:'folder' })
  primary.win.destroy()
  await nextTurn()
  assert.equal(reviews[0].win, secondary.win)
  assert.match(reviews[0].detail, /文件操作/)
  assert.equal(secondary.win.isDestroyed(), false)
  assert.equal(fileSession.retired, true)
  assert.equal(fileSession.closed, false)
  picker.resolve({ canceled:false, filePaths:['fixture'] })
  assert.doesNotMatch((await task).message, /已取消/)
  assert.equal(fileSession.closed, true)
  assert.equal(windows.unfinished(), false)
  secondary.win.close()
})

test('confirming a normal primary close discards both windows with a single review', async () => {
  const { primary, secondary, reviews, closed } = await fixture(1)
  secondary.draft = true
  primary.win.close()
  await nextTurn()
  assert.equal(reviews.length, 1)
  assert.equal(reviews[0].win, primary.win)
  assert.match(reviews[0].detail, /一起关闭/)
  assert.equal(secondary.win.isDestroyed(), true)
  assert.deepEqual(closed, [false])
})
