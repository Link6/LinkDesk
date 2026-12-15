const root = require('../../root.cjs')
const path = require('node:path')
const fs = require('node:fs')
const { spawn, execFileSync } = require('node:child_process')
const filename = 'MacModifiers.exe'
const message = 0x84D1
const { modifierInput } = require('../../../shared/input/mac-keys.js')
let developmentExe

function buildModifiers(dir) {
  const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  fs.mkdirSync(dir, { recursive:true })
  const exe = path.join(dir, filename)
  execFileSync(compiler, ['/nologo','/target:exe','/platform:x64','/optimize+','/r:System.Windows.Forms.dll',
    '/out:' + exe, path.join(root,'scripts/windows/MacModifiers.cs')], { windowsHide:true })
  return exe
}

function bindModifiers(win, packaged) {
  const web = win.webContents
  const handle = win.getNativeWindowHandle().readBigUInt64LE().toString()
  let child
  function stop() {
    const old = child
    child = null
    old?.kill()
  }
  function failed() {
    stop()
    if (!web.isDestroyed()) web.send('viewer-modifiers-failed')
  }
  win.hookWindowMessage(message, (w, l) => {
    if (!child || !win.isFocused() || web.isDestroyed()) return
    const index = w.readUInt32LE()
    const input = modifierInput(index, !!l.readUInt32LE())
    if (input) web.sendInputEvent(input)
    else if (index === 7) web.send('viewer-modifiers-ready')
  })
  function deactivate() {
    stop()
    if (!web.isDestroyed()) web.send('viewer-modifiers-stopped')
  }
  win.on('blur', deactivate)
  win.on('closed', stop)
  win.on('unresponsive', deactivate)
  web.on('render-process-gone', stop)
  web.on('did-start-navigation', (_, __, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) stop()
  })
  return active => {
    if (!active || !win.isFocused()) return stop()
    if (child) return
    try {
      const exe = packaged ? path.join(root, filename)
        : (developmentExe ??= buildModifiers(path.join(root,'.cache')))
      const proc = child = spawn(exe, [String(process.pid),handle], { windowsHide:true, stdio:['pipe','ignore','ignore'] })
      const exited = code => {
        if (child !== proc) return
        console.warn('Windows modifier helper unavailable', code)
        failed()
      }
      proc.on('error', exited)
      proc.on('exit', exited)
    } catch { failed() }
  }
}
module.exports = { buildModifiers, bindModifiers }
