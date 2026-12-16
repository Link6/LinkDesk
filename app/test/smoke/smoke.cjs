// Run with Electron, not node --test. Use a fresh profile and local VNC fixture.
// The second pass exercises the Mac layout on that fixture, not Apple's server.
const { app, BrowserWindow, ipcMain, dialog } = require('electron')
const { clipboard } = require('electron')
clipboard.read = async () => [{ types:['text/plain'] }]
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')
const { startFixture } = require('../fixtures/vnc-fixture.cjs')
const { connectionHealth, checkMini } = require('../support/health-session.cjs')
const { productName, version } = require('../../package.json')
const base = path.resolve(__dirname, '../..')
const cache = path.join(base, '.cache')
fs.mkdirSync(cache, { recursive: true })
const dataDir = fs.mkdtempSync(path.join(cache, 'smoke-'))
const profile = path.join(dataDir, productName)
const previous = path.join(dataDir, 'zDesk Desktop', 'devices.json')
const packaged = process.argv.includes('--package')
const resources = path.join(base, 'dist', process.argv.includes('--local') ? 'local' : '', 'LinkDesk-v' + version, 'resources')
const appRoot = packaged ? path.join(resources, 'app') : base
if (packaged) {
  Object.defineProperty(process, 'resourcesPath', { value:resources })
  Object.defineProperty(app, 'isPackaged', { value:true })
}
fs.mkdirSync(profile)
fs.mkdirSync(path.dirname(previous))
app.setPath('appData', dataDir)
app.setPath('userData', profile)
const legacy = JSON.stringify({ binary:'obsolete-path', recent: [
  { name: '旧版设备', id: 'old', mode: 'vnc', host: '127.0.0.1', port: 5900, favorite: true }
] })
fs.writeFileSync(previous, legacy)
app.disableHardwareAcceleration()
// Exercise the real close event without leaving a native question open in CI.
const closeQuestions = []
let acceptClose = false
const question = dialog.showMessageBox.bind(dialog)
dialog.showMessageBox = async (owner, options) => {
  if (options?.buttons?.[1] !== '仍然关闭') return question(owner, options)
  console.log('Reviewing close', options.detail, acceptClose)
  await delay(60)
  closeQuestions.push(options)
  return { response:acceptClose ? 1 : 0 }
}
const windows = []
let emulateMac = false, copyRequests = 0
let hasDraft = false
let lastInputSave
const handle = ipcMain.handle.bind(ipcMain)
let captureModifiers
ipcMain.handle = (name, handler) => {
  if (name === 'viewer-remote-copy') return handle(name, async (event, since) => {
    if (emulateMac && Number.isSafeInteger(since?.since)) copyRequests++
    return handler(event,since)
  })
  if (name === 'viewer-input') return handle(name, async (event, prefs) => {
    const result = await handler(event, prefs)
    lastInputSave = { bindings: prefs.bindings, error: result?.error }
    return result
  })
  if (name === 'viewer-remote-focus' && process.platform === 'win32') return handle(name, async (event, active) => {
    const result = await handler(event, active)
    if (emulateMac) {
      const win = BrowserWindow.fromWebContents(event.sender)
      captureModifiers ??= require(path.join(appRoot,'electron/main/windows/windows-modifiers.cjs')).bindModifiers(win, packaged)
      captureModifiers(active)
    }
    return result
  })
  if (name === 'viewer-draft') return handle(name, async (...args) => {
    const result = await handler(...args)
    hasDraft = args[1]
    return result
  })
  if (name !== 'viewer-init') return handle(name, handler)
  return handle(name, async (...args) => {
    const config = await handler(...args)
    return emulateMac ? { ...config, mode: 'ard', windows: true } : config
  })
}
app.on('browser-window-created', (_, win) => {
  if (win.getParentWindow()) return
  windows.push(win)
  win.webContents.session.setPermissionRequestHandler((web, perm, allow) => allow(perm === 'fullscreen' || perm === 'keyboardLock'))
  win.webContents.session.setPermissionCheckHandler((_,perm) => perm === 'fullscreen' || perm === 'keyboardLock')
  win.webContents.on('preload-error', (_, file, error) => console.error(file, error))
  win.webContents.on('console-message', message => {
    if (message.level === 'error') console.error(message.message, message.lineNumber)
  })
})
require(path.join(appRoot, 'electron/main/connection/discovery.cjs')).discover = notify => {
  const refresh = () => notify({ devices: [], problem: '' })
  refresh()
  return { refresh, close() {} }
}
require(path.join(appRoot, 'electron/main/index.cjs'))

async function until(check, label) {
  for (let i = 0; i < 160; i++) {
    if (await check()) return
    await delay(80)
  }
  throw Error('Timed out waiting for ' + label)
}
const run = (win, script) => win.webContents.executeJavaScript(script, true)
const toolsRoot = "document.getElementById('desktop-tools')?.shadowRoot"
const view = (win, script) => run(win, '(() => {const ui = id => ' + toolsRoot + '?.getElementById(id); ' + script + '})()')

async function capture(win, file) {
  await delay(150)
  const img = await win.webContents.capturePage()
  fs.writeFileSync(path.join(cache, file + '.png'), img.resize({ width: win.getContentSize()[0] }).toPNG())
}

function sendControlC(win) {
  for (const [type, keyCode, modifiers] of [
    ['keyDown', 'Control', ['control', 'isLeft']], ['keyDown', 'C', ['control']],
    ['keyUp', 'C', ['control']], ['keyUp', 'Control', ['isLeft']]
  ]) win.webContents.sendInputEvent({ type, keyCode, modifiers })
}

async function check() {
  const fixture = await startFixture({ scenic:true })
  try {
    await until(() => windows[0]?.isVisible(), 'home window')
    const home = windows[0]
    const atHome = script => run(home, script)
    await atHome("window.el = id => document.getElementById(id); void 0")
    await until(() => atHome("document.getElementById('version').textContent === " +
      JSON.stringify(productName + ' v' + version)), 'version')
    assert.equal(home.getTitle(), productName)
    assert.equal(await atHome("document.querySelector('.brand').textContent.trim()"), productName)
    assert.ok(await atHome("document.querySelector('.brand img').naturalWidth > 0"))
    assert.equal((await atHome('window.desktop.snapshot()')).recent[0].favorite, true)
    await atHome("window.desktop.forget('old')")
    await capture(home, 'home')
    await atHome("document.getElementById('quick-host').value='127.0.0.1:" + fixture.port +
      "';document.getElementById('quick').requestSubmit()")
    assert.equal(await atHome("document.getElementById('host').value"), '127.0.0.1')
    assert.equal(await atHome("document.getElementById('port').value"), String(fixture.port))
    await capture(home, 'editor')
    await atHome("el('alias').value='临时名称';el('mode').value='vnc';" +
      "el('mode').dispatchEvent(new Event('change', { bubbles:true }));el('save-device').click()")
    await until(() => atHome("!el('editor').open && document.querySelector('.row strong')?.textContent === '临时名称'"), 'save new device from form')
    assert.equal(windows.length, 1)
    await atHome("document.querySelector('.row').click();el('alias').value='本机测试'")
    await capture(home, 'save-device')
    home.focus()
    home.webContents.sendInputEvent({ type:'keyDown', keyCode:'S', modifiers:['control'] })
    home.webContents.sendInputEvent({ type:'keyUp', keyCode:'S', modifiers:['control'] })
    await until(() => atHome("!el('editor').open && document.querySelector('.row strong')?.textContent === '本机测试'"), 'Ctrl+S updates saved row')
    const draft = (await atHome('window.desktop.snapshot()')).recent
    assert.equal(draft.length, 1)
    assert.ok(draft[0].lastSaved && !draft[0].lastUsed && !draft[0].lastConnected)
    assert.equal(draft[0].ping, undefined)
    assert.ok((await atHome("window.desktop.testPing('unknown')")).error)
    await atHome("document.querySelector('.ping-button:not([hidden])').click()")
    await until(async () => Number.isFinite((await atHome('window.desktop.snapshot()')).recent[0].ping?.ms), 'selected saved device TCPing')
    assert.equal(windows.length, 1)
    await atHome("document.querySelector('.row').click();el('connection').requestSubmit()")
    for (const pass of [1, 2]) {
      await until(async () => {
        const error = await atHome("document.getElementById('error').textContent")
        if (error) throw Error(error)
        return windows[pass]?.isVisible()
      }, 'remote window')
      const win = windows[pass]
      const viewer = script => view(win, script)
      await until(() => viewer("return !!ui('keyboard')"), 'viewer preload')
      assert.equal(win.getTitle(), '本机测试 · ' + productName)
      if (emulateMac) {
        await until(() => run(win, "!!document.querySelector('.picker-target')"), 'picker')
        await until(async () => (await run(win, "document.querySelector('.picker-brand')?.textContent")) === productName, 'gateway branding')
        assert.equal(await run(win, "document.querySelector('.picker-target').getAttribute('aria-expanded')"), 'false')
        await run(win, "document.dispatchEvent(new Event('linkdesk:retryTarget'))")
      }
      await until(() => viewer("return ui('keyboard')?.disabled === false"), 'VNC desktop')
      assert.equal(await viewer("return ui('smart').hidden"), !emulateMac)
      assert.equal(await run(win, 'crossOriginIsolated'), true)
      assert.equal(await run(win, 'document.documentElement.dataset.linkdeskReady'), '1')
      assert.equal(await run(win, 'typeof window.require'), 'undefined')
      assert.ok(await run(win, "document.querySelector('.framebuffer').getBoundingClientRect().width <= innerWidth"))
      await require('../support/chrome-session.cjs')({ win, viewer, emulateMac, atHome, until, capture })
      await connectionHealth({win, viewer, atHome, emulateMac, until, capture})
      await viewer("ui('keyboard').click()")
      await capture(win, emulateMac ? 'mac-keyboard' : 'keyboard')
      const overlap = await viewer("return document.querySelector('.framebuffer').getBoundingClientRect().bottom - ui('keys').getBoundingClientRect().top")
      assert.ok(overlap <= 1, 'keyboard hides desktop by ' + overlap)
      const point = await viewer("const r=document.querySelector('.framebuffer').getBoundingClientRect(); return {x: Math.round(r.left+r.width/2), y: Math.round(r.top+r.height/2)}")
      win.webContents.sendInputEvent({ type: 'mouseMove', ...point })
      await until(() => fixture.pointers.some(p => Math.abs(p.x-800) <= 2 && Math.abs(p.y-450) <= 2), 'scaled remote pointer')
      fixture.pointers.length = 0
      fixture.keys.length = 0
      await viewer("ui('keys').querySelector('.kb-combo').click()")
      await until(() => fixture.keys.length >= 4, 'on-screen copy')
      const mod = emulateMac ? 0xffeb : 0xffe3
      const chord = sym => [{ down: true, keysym: sym }, { down: true, keysym: 99 },
        { down: false, keysym: 99 }, { down: false, keysym: sym }]
      assert.deepEqual(fixture.keys.splice(0), chord(mod))
      await viewer("ui('keyboard').click(); ui('fit').click()")
      assert.ok(await run(win, "document.querySelector('.framebuffer').getBoundingClientRect().width >= innerWidth - 1"))
      await until(async () => (await atHome('window.desktop.snapshot()')).recent[0].options?.zoom === '100', 'save 100% zoom')
      await viewer("ui('keyboard').click()")
      assert.equal(await viewer("return ui('fit').disabled && ui('fit').getAttribute('aria-pressed') === 'true'"), true)
      assert.ok(await viewer("return document.querySelector('.framebuffer').getBoundingClientRect().bottom <= ui('keys').getBoundingClientRect().top"))
      await viewer("ui('keyboard').click()")
      assert.equal(await viewer("return ui('fit').getAttribute('aria-pressed')"), 'false')
      await viewer("ui('fit').click()")
      await until(async () => (await atHome('window.desktop.snapshot()')).recent[0].options?.zoom === 'fit', 'save fit zoom')
      win.focus()
      const watchCopy = emulateMac && await viewer("return ui('clipboard').value === 'auto'")
      const before = copyRequests
      sendControlC(win)
      await until(() => fixture.keys.length >= 4, 'physical copy')
      assert.deepEqual(fixture.keys.splice(0), chord(mod))
      if (watchCopy) {
        await until(() => copyRequests > before, 'Mac copy reaches the native clipboard receiver')
        assert.equal(copyRequests,before+1)
      }
      await require('../support/transfer-session.cjs')({ win, viewer, run, capture, fixture, until, emulateMac, profile, chord, mod })
      if (emulateMac) {
        await viewer("ui('smart').click()")
        await until(() => viewer("return ui('smart').getAttribute('aria-pressed') === 'false'"), 'native Ctrl')
        sendControlC(win)
        await until(() => fixture.keys.length >= 4, 'native control')
        assert.deepEqual(fixture.keys.splice(0), chord(0xffe3))
        assert.equal((await atHome('window.desktop.snapshot()')).recent[0].options.keyMode, 'native')
        await run(win,"document.querySelector('.input-overlay').focus()")
        if (process.platform === 'win32') await until(() => run(win,
          "document.getElementById('desktop-tools').dataset.systemKeys === 'remote'"), 'Windows modifier helper ready').catch(async error => {
            console.error(await viewer("return [document.hasFocus(),document.activeElement.className,document.getElementById('desktop-tools').dataset.systemKeys,ui('toast').textContent,ui('sheet').hidden,ui('input-panel').hidden]"))
            throw error
          })
        const { modifierInput, macSwitches } = require(path.join(appRoot,'shared/input/mac-keys.js'))
        const modifier = (code, down) => win.webContents.sendInputEvent(modifierInput(macSwitches.indexOf(code),down))
        const tap = keyCode => {
          for (const type of ['keyDown','keyUp']) win.webContents.sendInputEvent({type,keyCode})
        }
        modifier('MetaLeft',true)
        tap('C')
        modifier('MetaLeft',false)
        await until(() => fixture.keys.length >= 4, 'captured Win+C')
        assert.deepEqual(fixture.keys.splice(0),chord(0xffeb))
        modifier('CapsLock',true)
        modifier('CapsLock',false)
        await until(() => fixture.keys.length >= 4, 'short Caps Lock')
        assert.deepEqual(fixture.keys.splice(0),chord(0xffe3).map(k => k.keysym === 99 ? {...k, keysym:32} : k))
        modifier('ControlLeft',true)
        tap('V')
        modifier('ControlLeft',false)
        await until(() => fixture.keys.length >= 4, 'literal Ctrl+V')
        assert.deepEqual(fixture.keys.splice(0),chord(0xffe3).map(k => k.keysym === 99 ? {...k, keysym:118} : k))
        win.setSize(760, 570)
        await viewer("ui('keyboard').click()")
        await until(() => viewer("const r=document.querySelector('.framebuffer').getBoundingClientRect(); return innerWidth < 800 && r.top >= ui('caption').getBoundingClientRect().bottom - 1 && r.bottom < ui('keys').getBoundingClientRect().top"), 'compact keyboard fit')
        await capture(win, 'keyboard-small')
        assert.equal(await viewer("return ui('toast').textContent"), '已关闭快捷键转换')
        modifier('CapsLock',true)
        await until(() => viewer("return ui('toast').textContent === '远端大写已开启'"), 'long Caps Lock')
        modifier('CapsLock',false)
        tap('A')
        await until(() => fixture.keys.length >= 2, 'upper case')
        assert.deepEqual(fixture.keys.splice(0),[{down:true,keysym:65},{down:false,keysym:65}])
        modifier('CapsLock',true)
        modifier('CapsLock',false)
        modifier('AltLeft',true)
        await until(() => fixture.keys.length === 1, 'held Alt')
        await run(win,"document.querySelector('.input-overlay').blur()")
        await until(() => fixture.keys.length === 2, 'blur releases Alt')
        assert.deepEqual(fixture.keys.splice(0),[{down:true,keysym:0xffe9},{down:false,keysym:0xffe9}])
        assert.equal(await run(win,"document.getElementById('desktop-tools').dataset.systemKeys"),'local')
        await viewer("ui('keyboard').click();ui('full').click()")
        await until(() => viewer("return ui('full').getAttribute('aria-pressed') === 'true'"), 'fullscreen')
        assert.ok(await run(win, '!!document.fullscreenElement'))
        assert.ok(await viewer("return ui('ping-bar').offsetWidth && ui('bar').offsetWidth < innerWidth && /ms$/.test(ui('ping-bar').textContent)"))
        assert.ok(await viewer("return !ui('caption').offsetHeight && document.querySelector('.screen').getBoundingClientRect().top === 0"))
        await viewer("ui('collapse').click()")
        assert.equal(await viewer("return ui('handle').hidden"), false)
        win.webContents.sendInputEvent({ type:'mouseMove', x:25, y:2 })
        assert.ok(await viewer("return ui('bar').hidden"))
        win.webContents.sendInputEvent({ type:'mouseMove', x:await viewer('return Math.round(innerWidth/2)'), y:2 })
        await until(() => viewer("return !ui('bar').hidden"), 'center reveal')
        await viewer("ui('full').click()")
        await until(async () => !win.isFullScreen() && await run(win, '!document.fullscreenElement'), 'exit fullscreen')
        await until(() => viewer("return ui('caption').offsetHeight >= 38 && navigator.windowControlsOverlay.visible"), 'restore caption')
        await require('../support/input-session.cjs')({
          win, viewer, sendControlC, fixture, until, atHome, profile, inputSave: () => lastInputSave
        })
      }
      await viewer("if(ui('bar').hidden)ui('handle').click();ui('more').click()")
      await until(() => run(win, "!!document.querySelector('.toolbar')"), 'gateway menu')
      assert.ok(await viewer("return document.querySelector('.toolbar').getBoundingClientRect().top >= ui('bar').getBoundingClientRect().bottom"), 'gateway menu visible below toolbar')
      assert.equal(await run(win,"!!document.querySelector('.sk-panel') || document.querySelector('.toolbar').innerText.includes('全屏')"), false)
      await viewer("ui('more').click()")
      await until(() => viewer("return !ui('keyboard').disabled"), 'menu closed')
      await until(() => viewer("return !ui('mini').disabled"), 'mini enabled')
      await viewer("ui('mini').click()")
      await until(() => viewer("return ui('mini').textContent === '还原'"), 'mini button')
      console.log('Mini mode', win.getBounds(), win.isAlwaysOnTop(), win.isFullScreen())
      await until(() => win.isAlwaysOnTop(), 'mini')
      win.setSize(360,230)
      await until(() => viewer("return innerWidth <= 360 && ui('bar').offsetWidth < innerWidth"), 'minimum-size toolbar')
      await until(() => viewer("return ui('toast').hidden"), 'mini notice dismissed')
      await viewer("if(ui('bar').hidden)ui('handle').click()")
      await capture(win, 'viewer-mini')
      if (emulateMac) await checkMini({win, viewer, until, fixture, sendControlC})
      else await viewer("ui('mini').click()")
      await until(async () => !win.isAlwaysOnTop() && await viewer("return ui('mini').textContent === '迷你'"), 'restore')
      await viewer("ui('input-tools').click();ui('input-tab-text').click()")
      await until(() => viewer("return !ui('input-panel').hidden"), 'input')
      if (!emulateMac) {
        // No echo from basic VNC. Never inject a stale paste, even after timeout.
        fixture.keys.length = 0
        await viewer("ui('input-draft').value='retained';ui('input-draft').dispatchEvent(new Event('input'));ui('input-submit').click()")
        await until(() => viewer("return !ui('input-draft').readOnly"), 'unconfirmed clipboard result')
        assert.equal(await viewer("return ui('input-draft').value"), 'retained')
        assert.equal(fixture.keys.length,0)
        assert.equal(fixture.texts.at(-1),'retained')
        fixture.echo(true)
        await viewer("ui('input-draft').value='verified';ui('input-draft').dispatchEvent(new Event('input'));ui('input-submit').click()")
        await until(() => fixture.keys.length >= 4, 'verified clipboard paste').catch(async error => {
          console.error('Paste state', await viewer("return { focus:document.hasFocus(), feedback:ui('input-panel').querySelector('.it-feedback').textContent, active:document.visibilityState }"))
          throw error
        })
        assert.deepEqual(fixture.keys.splice(0), chord(0xffe3).map(k => ({ ...k, keysym:k.keysym === 99 ? 118 : k.keysym })))
        assert.equal(await viewer("return ui('input-draft').value"), '')
        fixture.echo(false)
        await until(() => !hasDraft, 'sent draft cleared')
        await viewer("ui('input-draft').value='keep local';ui('input-draft').dispatchEvent(new Event('input'))")
        await until(() => hasDraft, 'draft notification')
        await viewer("ui('disconnect').click()")
        await until(() => closeQuestions.length >= 1, 'discard draft warning')
        assert.ok(!win.isDestroyed() && closeQuestions[0].cancelId === 0)
        assert.ok(closeQuestions[0].detail.includes('草稿') && !closeQuestions[0].detail.includes('keep local'))
        assert.equal(await viewer("return ui('input-draft').value"), 'keep local')
        await until(() => viewer("return document.hasFocus()"), 'restore focus to retained draft')
        await viewer("ui('input-draft').value='';ui('input-draft').dispatchEvent(new Event('input'))")
        await until(() => !hasDraft, 'discarded draft cleared')
      }
      await viewer("ui('input-panel').querySelector('.it-close').click()")
      if (!emulateMac) {
        const choose = dialog.showOpenDialog
        let finish
        dialog.showOpenDialog = () => new Promise(resolve => { finish = resolve })
        try {
          await viewer("ui('tools').click();ui('sheet').querySelector('[data-page=share]').click();ui('sheet').querySelector('[data-file=folder]').click()")
          await until(() => !!finish, 'pending file selection')
          win.close()
          await until(() => closeQuestions.length >= 2, 'file operation warning')
          assert.ok(!win.isDestroyed() && closeQuestions[1].detail.includes('文件'))
          assert.ok(!closeQuestions[1].detail.includes('草稿'))
        } finally {
          dialog.showOpenDialog = choose
          finish?.({canceled:true, filePaths:[]})
        }
        await until(() => viewer("return !ui('file-state').textContent"), 'file selection cancelled')
        await viewer("ui('dismiss').click()")
      }
      assert.ok((await atHome('window.desktop.snapshot()')).recent[0].lastConnected)
      if (emulateMac) {
        const other = await startFixture()
        try {
          const info = { id:'second', mode:'vnc', host:'localhost',name:'第二台',port:other.port,password:'',
            useBackup:true, backupHost:'127.0.0.1', backupPort:other.port, options:{autoStart:true,clipboard:'off'} }
          const launch = await atHome('window.desktop.connect(' + JSON.stringify(info) + ')')
          assert.ok(!launch.error, launch.error)
          await until(async () => (await atHome('window.desktop.snapshot()')).sessions.filter(s => s.status === 'connected').length === 2, 'parallel sessions')
          const second = windows[3]
          assert.notEqual(second.webContents.session, win.webContents.session)
          await until(() => view(second, "return ui('ping').title.includes('备用地址') && /ms$/.test(ui('ping').textContent)"), 'backup TCPing')
          const firstCount = fixture.accepts, secondCount = other.accepts
          const check = await atHome("window.desktop.testPing('second')")
          assert.ok(check.ping.backup && Number.isFinite(check.ping.ms))
          await until(() => other.accepts === secondCount + 1, 'test active backup endpoint')
          assert.equal(fixture.accepts, firstCount)
          home.close()
          await until(() => !home.isVisible(), 'keep sessions on home close')
          assert.equal(win.isDestroyed(), false)
          await view(second,"ui('tabs').click();ui('home').click()")
          await until(() => home.isVisible(), 'return home')
          await view(second,"ui('disconnect').click()").catch(()=>{})
          await until(async () => second.isDestroyed() && (await atHome('window.desktop.snapshot()')).sessions.length === 1,'independent disconnect')
          await atHome("window.desktop.forget('second')")
        } finally { await other.close() }
      }
      if (!emulateMac && process.argv.includes('--live-timer')) {
        await require('../support/health-session.cjs').liveTimer({fixture, viewer, atHome, until})
      }
      acceptClose = emulateMac
      await viewer("ui('disconnect').click()").catch(() => {})
      await until(async () => win.isDestroyed() && !(await atHome('window.desktop.snapshot()')).active, 'disconnect')
      assert.equal(closeQuestions.length, emulateMac ? 3 : 2)
      console.log('Passed', emulateMac ? 'simulated Mac layout' : 'VNC layout', 'TCPing, mini protection, close confirmation')
      if (!emulateMac) {
        await atHome("document.getElementById('recent').click();document.querySelector('.favorite').click()")
        await until(async () => (await atHome('window.desktop.snapshot()')).recent[0]?.favorite, 'favorite')
        await atHome("document.getElementById('favorites').click()")
        await capture(home, 'favorites')
        assert.equal(await atHome("document.querySelector('.row strong').textContent"), '本机测试')
        await atHome('window.desktop.settings({autoStart:false})')
        emulateMac = true
        await atHome("document.querySelector('.row').click();document.getElementById('connection').requestSubmit()")
      }
    }
    await atHome("document.querySelector('.forget').click(); document.getElementById('confirm-forget').click()")
    await until(async () => !(await atHome('window.desktop.snapshot()')).recent.length, 'forget')
    assert.doesNotMatch(fs.readFileSync(path.join(profile, 'devices.json'), 'utf8'), /password|cookie/)
    assert.equal(fs.readFileSync(previous, 'utf8'), legacy)
    assert.equal(fs.existsSync(path.join(profile,'sessions')),false,'no session scratch directory')
    console.log('PASS', packaged ? 'packaged' : 'development', 'gateway, startup, controls, input, display, multi-session, devices and settings')
  } finally { await fixture.close() }
}

check().catch(async err => {
  console.error(err)
  for (const win of BrowserWindow.getAllWindows()) {
    console.error(await run(win, "document.body.innerText.slice(0,450)").catch(() => 'closed'))
  }
  app.once('will-quit', () => app.exit(1))
}).finally(() => app.quit())
