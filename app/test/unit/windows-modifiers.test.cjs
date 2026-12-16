const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')

test('the Windows modifier helper follows the focused document and ignores old exits', t => {
  const processes = [], inputs = [], events = []
  t.mock.method(require('node:child_process'), 'spawn', () => {
    const child = Object.assign(new EventEmitter(), { kill() { this.killed = true } })
    processes.push(child)
    return child
  })
  const { bindModifiers } = require('../../electron/main/windows/windows-modifiers.cjs')
  const web = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, send: channel => events.push(channel), sendInputEvent: event => inputs.push(event)
  })
  const win = Object.assign(new EventEmitter(), {
    webContents: web, isFocused: () => true, getNativeWindowHandle: () => Buffer.alloc(8),
    hookWindowMessage(_, callback) { this.modifier = callback }
  })
  const activate = bindModifiers(win, true)
  activate(true)
  activate(true)
  assert.equal(processes.length, 1)
  web.emit('did-start-navigation', { isMainFrame:false, isSameDocument:false })
  web.emit('did-start-navigation', { isMainFrame:true, isSameDocument:true })
  win.modifier(Buffer.alloc(4), Buffer.from([1,0,0,0]))
  assert.deepEqual(inputs, [{ type:'keyDown', keyCode:'F13', modifiers:['control','alt','shift','meta'] }])
  web.emit('did-start-navigation', { isMainFrame:true, isSameDocument:false })
  assert.equal(processes[0].killed, true)
  activate(true)
  processes[0].emit('exit', 0)
  win.emit('blur')
  assert.equal(processes[1].killed, true)
  assert.deepEqual(events, ['viewer-modifiers-stopped'])
})
