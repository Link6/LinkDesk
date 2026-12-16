// Simulate the macOS renderer contract using only local fixtures. The traffic
// light markers in captures stand in for AppKit, which is outside capturePage.
const { app, BrowserWindow, ipcMain, nativeImage } = require('electron')
const { setTimeout: delay } = require('node:timers/promises')
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { bundleViewer } = require('../../scripts/build-ui.cjs')
const { readSettings, presets } = require('../../electron/main/storage/profiles.cjs')
const { summarize } = require('../../electron/main/connection/tcp-health.cjs')
const { bridgeVersion } = require('../../../contracts/viewer.ts')
const { productName, version } = require('../../package.json')
const { scenicDesktop } = require('../fixtures/vnc-fixture.cjs')
const base = path.join(__dirname, '../..')
const cache = path.join(base, '.cache')
fs.mkdirSync(cache, {recursive:true})
const scratch = fs.mkdtempSync(path.join(cache, 'mac-ui-'))
const packaged = process.argv.includes('--package')
const folder = 'LinkDesk.app/Contents/Resources/app'
const root = packaged ? path.join(scratch,folder) : base
if (packaged) {
  const zip = path.join(base,'dist',process.argv.includes('--local') ? 'local' : '', 'LinkDesk-v' + version + '-macOS-arm64-preview.zip')
  require('node:child_process').execFileSync(process.platform === 'win32' ? 'tar.exe' : 'tar',
    ['-xf',zip,'-C',scratch,folder + '/'],{windowsHide:true})
}
app.setPath('userData', scratch)
app.disableHardwareAcceleration()
if (!packaged) require('../../scripts/build-ui.cjs').bundlePages(root)

const settings = readSettings({recent:[
  {id:'one', mode:'ard', name:'设计室 Mac', host:'studio.local', port:5900, username:'test', favorite:true, lastConnected:1},
  {id:'two', mode:'rdp', name:'办公室电脑', host:'office.local', port:3389, username:'test', favorite:true, lastConnected:1},
  {id:'three', mode:'vnc', name:'家中工作站', host:'home.local', port:5900, lastSaved:1}
]})
const scenes = presets(settings.preferences)
function sample(values) {
  const samples = values.map((ms, i) => ({at:Date.now() - 30000 * (values.length - 1 - i), ms, error:null}))
  return { ...summarize(samples), samples, auto:true }
}
const sessions = settings.recent.slice(0, 2).map((item,i) => ({
  ...item, status:'connected', ping:sample(i ? [32.1] : [7,6.6,5.7,9.5,10.1,8.7,5,6.2,5.5,8.9,6.9,5.3,6.4,7.1,6.9,6.2])
}))
const focus = [], errors = []
let selected, saved, exits = 0
ipcMain.handle('snapshot', () => ({ ...settings, productName, version, scenes, devices:[], sessions }))
ipcMain.handle('focus-viewer', (_, id) => { selected = id })
ipcMain.handle('save-device', (_, device) => { saved = device; return {} })
ipcMain.handle('viewer-init', () => ({
  ...sessions[0], ...scenes.default, sessions, windows:false, platform:'darwin', input:{}
}))
ipcMain.handle('viewer-status', () => ({}))
const fileActions = []
ipcMain.handle('viewer-clipboard-files', () => ({token:'synthetic-finder-selection'}))
ipcMain.handle('viewer-files', (_,input) => { fileActions.push(input); return {} })
ipcMain.handle('viewer-mini', (_, mini) => ({mini}))
ipcMain.handle('viewer-remote-focus', (_, value) => { focus.push(value) })
ipcMain.handle('viewer-exit-fullscreen', event => {
  exits++
  event.sender.send('viewer-fullscreen', false)
  return {}
})
async function waitFor(check, name) {
  for (let attempt=0; attempt<120; ++attempt) {
    if (await check()) return
    if (errors.length) throw Error(errors.join('\n'))
    await delay(40)
  }
  throw Error('Timed out waiting for ' + name)
}
async function create(file, preload, width, height) {
  const win = new BrowserWindow({
    width, height, frame:false, show:false, webPreferences:{preload, sandbox:true, contextIsolation:true, backgroundThrottling:false}
  })
  const web = win.webContents
  web.on('console-message', event => { if (event.level === 'error') errors.push(event.message) })
  web.on('preload-error', (_, f, err) => errors.push(f + ' ' + String(err)))
  await win.loadFile(file)
  await web.insertCSS(`
    * { transition:none !important }
    body:not(:has(#desktop-tools:not([data-caption])))::after {
      content:''; position:fixed; top:14px; left:14px; z-index:3000; pointer-events:none;
      width:12px; height:12px; border-radius:50%; background:#fc605b;
      box-shadow:20px 0 #fdbc40,40px 0 #34c84a;
    }`)
  const capture = async name => {
    console.log('Capturing', name)
    await web.capturePage()
    await delay(220)
    const image = await web.capturePage()
    fs.writeFileSync(path.join(cache,'mac-'+name+'.png'), image.resize({width:win.getContentSize()[0]}).toPNG())
  }
  return { win, web, run:code => web.executeJavaScript(code, true), capture }
}

async function home() {
  const preload = path.join(scratch, 'mac-preload.cjs')
  const source = fs.readFileSync(path.join(root,'electron/preload/home.cjs'),'utf8')
  fs.writeFileSync(preload, source.replace('platform: process.platform', "platform: 'darwin'"))
  const {win, run, capture} = await create(path.join(root,'frontend/index.html'), preload, 1060, 740)
  await run("window.el = id => document.getElementById(id); void 0")
  await waitFor(() => run("el('version').textContent"), 'home preload')
  const key = (code, modifiers = {metaKey:true}) => run(`
    window.dispatchEvent(new KeyboardEvent('keydown',{cancelable:true,code:'${code}',...${JSON.stringify(modifiers)}}))
  `)
  assert.equal(await run('document.documentElement.dataset.platform'), 'darwin')
  await run("el('recent').click()")
  assert.ok(await run("el('recent').getAttribute('aria-pressed') === 'true' && el('near').getAttribute('aria-pressed') === 'false'"))
  await capture('home')
  await key('KeyF')
  assert.equal(await run('document.activeElement.id'), 'search')
  await key('KeyL', {ctrlKey:true})
  assert.equal(await run('document.activeElement.id'), 'search')
  await key('KeyL')
  assert.equal(await run('document.activeElement.id'), 'quick-host')
  await key('Digit2')
  await waitFor(() => selected === 'two', 'session switch')
  win.setContentSize(760,570)
  await waitFor(() => run('innerWidth <= 760'), 'compact home')
  assert.ok(await run(`document.body.scrollWidth <= innerWidth && document.querySelector('.brand img').getBoundingClientRect().top >= 32`))
  await run("el('settings').click()")
  assert.ok(await run("el('update-check').offsetHeight && !el('update-folder').offsetHeight && !el('smartKeys').offsetHeight && el('autoPing').offsetHeight"))
  await run("el('preferences').close();el('help').click()")
  assert.ok(await run("el('mac-guide').offsetHeight && !el('windows-guide').offsetHeight && el('guide').innerText.includes('⌘')"))
  await run("el('guide').close();el('manual').click();el('host').value='demo.local';el('username').value='test'")
  assert.ok(await run("!el('keyMode').offsetHeight && el('keyMode').disabled && el('save-device').getAttribute('aria-keyshortcuts') === 'Meta+S'"))
  await key('KeyS')
  await waitFor(() => saved && run("!el('editor').open"), 'save with Command+S')
  assert.equal(saved.host, 'demo.local')
  assert.equal(saved.options.keyMode, undefined)
  assert.equal(saved.password, undefined)
  win.hide()
  return win
}

async function session(homeWindow) {
  const page = path.join(scratch, 'session.html')
  const pixels = scenicDesktop(1600,900)
  for (let offset=3; offset<pixels.length; offset+=4) pixels[offset]=255
  fs.writeFileSync(path.join(scratch, 'frame.png'), nativeImage.createFromBitmap(pixels,{width:1600,height:900}).toPNG())
  fs.writeFileSync(page, `<!DOCTYPE html><html data-linkdesk-ready="1" data-linkdesk-protocol="${bridgeVersion}"><head>
    <style>body{margin:0}canvas{background:url(frame.png);display:block}[data-linkdesk=input]{position:fixed;inset:0}</style>
    <script>
      window.actions = []
      document.addEventListener('linkdesk:command', event => {
        const {id, action} = JSON.parse(event.detail)
        actions.push(action)
        document.dispatchEvent(new CustomEvent('linkdesk:result', {detail:JSON.stringify({id, ok:true})}))
      })
    </script></head><body><div data-linkdesk="screen"><div data-linkdesk="surface">
      <canvas data-linkdesk="picture" style="width:1600px;height:900px"></canvas></div>
      <div data-linkdesk="input" tabindex="0"></div>
    </div></body></html>`)
  const {win, web, run, capture} = await create(page, packaged ? path.join(root,'frontend/dist/viewer.cjs') : bundleViewer(scratch), 1180, 704)
  const view = code => run(`(() => {const ui = id => document.getElementById('desktop-tools').shadowRoot.getElementById(id); ${code}})()`)
  await waitFor(() => run("!!document.getElementById('desktop-tools')"),'viewer preload')
  // Reproduce the same foreground activation on initial show and on restore.
  async function showSession(label) {
    win.show()
    if (process.platform === 'darwin') app.focus({ steal: true })
    web.focus()
    win.focus()
    try {
      // The viewer's shortcut routing follows the document's focus.
      await waitFor(() => win.isVisible() && run('document.hasFocus()'), label)
    } catch (error) {
      console.error(label, {
        window: win.isFocused(), visible: win.isVisible(), focused: web.isFocused(),
        document: await run('[document.visibilityState,document.hasFocus(),document.activeElement.tagName]')
      })
      throw error
    }
  }
  await showSession('session focus')
  await run(`document.dispatchEvent(new CustomEvent('linkdesk:state', {
    detail:JSON.stringify({connected:true,blocked:false,phase:'connected',status:'connected',codec:'JPEG',width:1600,height:900,drawMs:3,queueMs:1,fps:30,mbps:2.44})
  }))`)
  await waitFor(() => focus.at(-1) === true, 'remote focus')
  web.sendInputEvent({type:'keyDown',keyCode:'V',modifiers:['meta']})
  web.sendInputEvent({type:'keyUp',keyCode:'V',modifiers:['meta']})
  await waitFor(() => fileActions.length > 0, 'Command+V on the remote surface')
  assert.equal(fileActions.length,1)
  assert.equal(fileActions[0].type,'paste')
  assert.equal(fileActions[0].token,'synthetic-finder-selection')
  assert.ok(await view("return ui('caption').offsetHeight === 38 && ui('caption').querySelector('img').getBoundingClientRect().left >= 80 && ui('smart').hidden"))
  await view("ui('input-tools').click();ui('input-tab-text').click()")
  await waitFor(() => focus.at(-1) === false, 'draft focus')
  assert.ok(await view("return ui('input-page-text').innerText.includes('⌘')"))
  await view("ui('input-tools').click()")
  await waitFor(() => focus.at(-1) === true, 'restored remote focus')
  assert.deepEqual(focus,[true,false,true])
  // Give AppKit another window in the same process to focus while the viewer
  // is hidden. Chromium can still retain the active element in the viewer.
  homeWindow.showInactive()
  win.hide()
  await waitFor(() => run('!document.hasFocus()'), 'hidden session')
  await waitFor(() => focus.at(-1) === false, 'local shortcuts while the window is hidden')
  await showSession('visible session')
  await waitFor(() => focus.at(-1) === true, 'remote focus after the window returns')
  homeWindow.hide()
  await view("ui('ping').click();ui('hud-toggle').click()")
  await capture('session')
  await view("ui('dismiss').click(); ui('keyboard').click()")
  assert.ok(await view("return !ui('keys').hidden && ui('keys').querySelectorAll('.kb-row').length === 6"))
  await view("ui('keyboard').click(); ui('tools').click()")
  assert.ok(await view("return !ui('picture').hidden"))
  await view("ui('sheet').querySelector('[data-page=share]').click()")
  assert.ok(await view("return !ui('share').hidden && ui('share').innerText.includes('⌘V')"))
  await view("ui('dismiss').click(); ui('tabs').click()")
  assert.equal(await view("return ui('list').children.length"), sessions.length)
  await view("ui('dismiss').click()")
  web.send('viewer-fullscreen',true)
  await waitFor(() => view("return ui('caption').hidden && ui('mini').disabled && ui('full').textContent === '退出全屏'"), 'native fullscreen')
  await view("ui('full').click()")
  await waitFor(() => view("return !ui('caption').hidden && !ui('mini').disabled"), 'native exit')
  assert.equal(exits,1)
  assert.equal(await run("actions.includes('fullscreen')"), false)
  await view("ui('full').click()")
  assert.equal(await run("actions.includes('fullscreen')"), true)
  await view("ui('mini').click()")
  win.setContentSize(360,230)
  await waitFor(() => view("return innerWidth <= 360 && ui('mini').textContent === '还原'"), 'mini')
  await view("if(!ui('bar').hidden)ui('collapse').click()")
  assert.ok(await view(`const rect = id => ui(id).getBoundingClientRect()
    return rect('name').width > 30 && rect('identity').right < rect('handle').left &&
      rect('handle').right < rect('ping').left && rect('ping').right <= innerWidth`))
  await capture('mini')
}
app.whenReady().then(async () => {
  setTimeout(() => { console.error('macOS UI test timed out'); app.exit(1) }, 20000).unref()
  const homeWindow = await home()
  await session(homeWindow)
  assert.deepEqual(errors,[])
  console.log(packaged ? 'Packaged' : 'Development', 'PASS simulated macOS renderer, Command keys, native and immersive fullscreen, focus, TCPing and mini')
  app.quit()
}).catch(error => { console.error(error); app.exit(1) })
