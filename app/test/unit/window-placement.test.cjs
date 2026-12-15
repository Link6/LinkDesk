const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { fitBounds, watchDisplays } = require('../../electron/main/windows/window-placement.cjs')

const rect = (x, y, width, height) => ({ x, y, width, height })
const home = { id: 1, scaleFactor: 1.5, workArea: rect(0, 40, 1600, 900) }
const left = { id: 2, scaleFactor: 2, workArea: rect(-1280, -200, 1280, 1024) }
const side = rect(-1210, -110, 900, 690)

test('keep usable windows on mixed-DPI, negative and spanning displays', () => {
  for (const bounds of [side, rect(84, 36, 950, 650), rect(-320, 105, 1440, 900),
    rect(1240, 650, 510, 328), rect(-1274, -200, 360, 230)]) {
    assert.equal(fitBounds(bounds, [home, left], home), bounds)
  }
})

test('center stranded windows on the primary work area without applying scale twice', () => {
  const missing = rect(4500, -1400, 901, 601)
  assert.deepEqual(fitBounds(missing, [left, home], home), rect(349, 189, 901, 601))
  assert.deepEqual(fitBounds(missing, [home, left], left), rect(-1091, 11, 901, 601))
  assert.deepEqual(fitBounds(side, [home], home), rect(350, 145, 900, 690))
})

test('recover a hidden caption or narrow sliver on the most visible display', () => {
  const buried = rect(-1120, -320, 900, 690)
  const recovered = fitBounds(buried, [home, left], home)
  assert.deepEqual(recovered, rect(-1120, -200, 900, 690))
  assert.equal(fitBounds(recovered, [home, left], home), recovered)
  assert.deepEqual(fitBounds(rect(1580, 74, 500, 290), [home], home), rect(1100, 74, 500, 290))
  assert.deepEqual(fitBounds(rect(20, 930, 500, 290), [home], home), rect(20, 650, 500, 290))
})

test('fit a large lost window on a small display and tolerate transient missing geometry', () => {
  const tiny = { workArea: rect(48, 10, 620, 410), scaleFactor: 2.25 }
  assert.deepEqual(fitBounds(side, [tiny], tiny), tiny.workArea)
  assert.deepEqual(fitBounds(side, [{ bounds: home.workArea }]), rect(350, 145, 900, 690))
  assert.deepEqual(fitBounds(side, [], home), rect(350, 145, 900, 690))
  assert.equal(fitBounds(side, [{ workArea: rect(0, 0, 0, 0) }]), side)
})

function windowAt(bounds, state = {}) {
  return Object.assign(new EventEmitter(), {
    bounds, moves: [],
    isDestroyed() { return !!this.destroyed },
    isFullScreen() { return !!this.full },
    isMaximized() { return !!this.maximized },
    isMinimized() { return !!this.minimized },
    isVisible() { return !this.hidden },
    getBounds() { return this.bounds },
    setBounds(next) {
      assert.ok(!this.destroyed && !this.minimized && !this.full && !this.maximized && !this.hidden)
      this.bounds = next
      this.moves.push(next)
    }
  }, state)
}

function watch(t, windows) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const screen = Object.assign(new EventEmitter(), {
    displays: [home], checks: 0,
    getPrimaryDisplay() { return home },
    getAllDisplays() { this.checks++; return this.displays }
  })
  const dispose = watchDisplays({ screen, BrowserWindow: { getAllWindows: () => windows } })
  t.after(dispose)
  return { screen, dispose, settle: () => t.mock.timers.tick(250) }
}

test('coalesce removal and layout changes, leave normal windows and mini z-order alone', t => {
  const unaffected = windowAt(rect(40, 80, 900, 650))
  const mini = windowAt(rect(-1150, 40, 510, 328), { topmost: true })
  const closed = windowAt(side)
  const { screen, settle } = watch(t, [unaffected, mini, closed])
  screen.emit('display-metrics-changed', {}, home, ['unrelated'])
  settle()
  assert.equal(screen.checks, 0)
  screen.emit('display-removed', {}, left)
  screen.emit('display-metrics-changed', {}, home, ['workArea'])
  screen.emit('display-metrics-changed', {}, home, ['scaleFactor'])
  closed.destroyed = true
  assert.equal(mini.moves.length, 0)
  settle()
  assert.equal(screen.checks, 1)
  assert.deepEqual(mini.moves, [rect(545, 326, 510, 328)])
  assert.ok(mini.topmost)
  assert.deepEqual(unaffected.moves, [])
  assert.deepEqual(closed.moves, [])
})

test('use the final work area and defer relocation until the window returns to normal', t => {
  const transitions = [['minimized', 'restore'], ['full', 'leave-full-screen'], ['maximized', 'unmaximize'], ['hidden', 'show']]
  const windows = transitions.map(([flag]) => windowAt(side, { [flag]: true }))
  const { screen, settle } = watch(t, windows)
  for (const change of ['scaleFactor', 'workArea', 'bounds', 'rotation']) {
    screen.emit('display-metrics-changed', {}, home, [change])
    settle()
  }
  assert.equal(screen.checks, 4)
  for (const [index, [flag, event]] of transitions.entries()) {
    const win = windows[index]
    assert.equal(win.listenerCount(event), 1)
    assert.deepEqual(win.moves, [])
    win[flag] = false
    win.emit(event)
  }
  windows[0].bounds = rect(50, 100, 900, 690) // Windows already repaired this one.
  settle()
  assert.deepEqual(windows[0].moves, [])
  for (const win of windows.slice(1)) assert.deepEqual(win.moves, [rect(350, 145, 900, 690)])
  for (const win of windows) assert.deepEqual(win.eventNames(), [])
})

test('closed windows and shutdown remove listeners and cancel pending relocation', t => {
  const first = windowAt(side, { minimized: true })
  const second = windowAt(side, { full: true })
  const { screen, settle, dispose } = watch(t, [first, second])
  screen.emit('display-removed', {}, left)
  settle()
  first.destroyed = true
  first.emit('closed')
  assert.deepEqual(first.eventNames(), [])
  second.full = false
  second.emit('leave-full-screen')
  dispose()
  settle()
  assert.deepEqual(second.moves, [])
  assert.deepEqual(second.eventNames(), [])
  assert.deepEqual(screen.eventNames(), [])
})
