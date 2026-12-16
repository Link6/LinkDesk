// @ts-check
/** @import { HomeEvents } from '../../../contracts/channels.ts' */
const root = require('../root.cjs')
const { app, BrowserWindow, dialog, Menu, screen, safeStorage } = require('electron')
const path = require('node:path')
const fs = require('node:fs/promises')
const { discover } = require('./connection/discovery.cjs')
const { cleanSessions } = require('./connection/gateway.cjs')
const { openVault } = require('./storage/vault.cjs')
const { openStore } = require('./storage/profiles.cjs')
const { watchDisplays } = require('./windows/window-placement.cjs')
const { productName } = require('../../package.json')
const { desktopUpdates } = require('./updates/manager.ts')
const { createDiagnostics } = require('./diagnostics.ts')
const { createEngineAdapter } = require('./connection/engine.ts')
const { desktopFeatures, runtime, loadModule } = require('./connection/runtime.cjs')
const { createConnectionService } = require('./application/connection-service.ts')
const { createDeviceOperations } = require('./application/device-operations.ts')
const { createDeviceService } = require('./application/device-service.ts')
const { createSessionManager } = require('./application/session-manager.ts')
const { createWindowManager } = require('./windows/window-manager.cjs')
const { registerActions } = require('./ipc/register.ts')
const { snapshot } = require('./ipc/replies.ts')
const targetRuntime = runtime(process.platform, process.arch)
const { caption } = targetRuntime
const features = desktopFeatures(targetRuntime.platform)

const page = path.join(root, 'frontend/index.html')
/** @type {Electron.BrowserWindow | null} */
let home = null
/** @type {ReturnType<typeof discover> | undefined} */
let scan
/** @type {ReturnType<typeof createWindowManager> | undefined} */
let windows
/** @type {ReturnType<typeof createSessionManager> | undefined} */
let sessions
/** @type {ReturnType<typeof createDeviceService> | undefined} */
let devices
/** @type {ReturnType<typeof watchDisplays> | undefined} */
let stopWatchingDisplays
/** @type {import('./diagnostics.ts').Diagnostics | undefined} */
let diagnostics
let quitting = false
let drained = false

/** @template {keyof HomeEvents} K @param {K} channel @param {HomeEvents[K]} data */
function notify(channel, data) {
  if (!home || home.isDestroyed()) return
  if (channel === 'devices' && !snapshot(data)) {
    diagnostics?.report('snapshot', 'INVALID_RESPONSE')
    return
  }
  home.webContents.send(channel, data)
}

function focusHome() {
  if (!quitting && home) windows?.focus(home)
}

async function launch() {
  const directory = app.getPath('userData')
  diagnostics = createDiagnostics(path.join(directory, 'logs'))
  const { report } = diagnostics
  const file = path.join(directory, 'devices.json')
  const appData = app.getPath('appData')
  const legacyFile = path.relative(path.join(appData, productName), directory) === ''
    ? path.join(appData, 'zDesk Desktop', 'devices.json') : undefined
  let store
  try { store = await openStore(file, legacyFile) }
  catch (err) {
    if (!(err instanceof SyntaxError)) throw err
    await fs.rename(file, file + '.' + Date.now() + '.bak')
    store = await openStore(file)
    dialog.showErrorBox('已备份旧设置', '连接记录文件损坏，已保留原文件并恢复默认设置。')
  }
  const vault = await openVault(path.join(directory,'vault'), safeStorage)
  await vault.prune(store.value.recent)
  await cleanSessions(path.join(directory,'sessions'))
  if (!app.isPackaged) require('../../scripts/build-ui.cjs').bundlePages(root)
  const viewerPreload = app.isPackaged ? path.join(root, 'frontend/dist/viewer.cjs')
    : require('../../scripts/build-ui.cjs').bundleViewer(root)
  Menu.setApplicationMenu(features.appMenu ? Menu.buildFromTemplate([
    { role:'appMenu' },
    { label:'连接', submenu:[
      { label:'显示设备列表', accelerator:'Cmd+Shift+L', click:focusHome },
      { type:'separator' }, { role:'close', label:'关闭窗口' }
    ] },
    { role:'editMenu', label:'编辑' },
    { role:'windowMenu', label:'窗口' }
  ]) : null)
  stopWatchingDisplays = watchDisplays({ screen, BrowserWindow })
  home = new BrowserWindow({ ...caption, width: 1060, height: 740, minWidth: 760, minHeight: 570,
    show: false, title: productName, backgroundColor: '#f6f8fc',
    webPreferences: { preload: path.join(root, 'electron/preload/home.cjs'), sandbox: true,
      contextIsolation: true, nodeIntegration: false } })
  home.webContents.on('will-navigate', e => e.preventDefault())
  home.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const updates = desktopUpdates(home, directory, features.directoryUpdates,
    () => !quitting && !sessions?.occupied() && !windows?.hasViewers() && !windows?.unfinished(),
    message => notify('update', { message }))
  const operations = createDeviceOperations()
  const prepareEngine = createEngineAdapter(() => loadModule(targetRuntime, app.isPackaged ? process.resourcesPath : null))
  const connection = createConnectionService({ home, store, vault, prepareEngine })
  windows = createWindowManager({ features, caption, viewerPreload, notify, report, isQuitting: () => quitting })
  sessions = createSessionManager({
    home, store, vault, windows, notify, connection, operations, report,
    publishDevices: () => devices?.update()
  })
  devices = createDeviceService({ store, vault, notify, sessions, operations })
  scan = discover(devices.discovered)
  registerActions({ features, home, page, scan: () => scan?.refresh(), windows, sessions, devices, updates, report })
  home.on('close', event => {
    if (!quitting && (features.appMenu || sessions?.occupied() || windows?.hasViewers())) { event.preventDefault(); home?.hide() }
  })
  home.on('closed', () => { home = null; app.quit() })
  await home.loadFile(page)
  if (!quitting) home.show()
  if (store.migrationWarning) notify('notice', store.migrationWarning)
  if (app.isPackaged) {
    const check = () => {
      if (quitting || !store.value.preferences.autoUpdate) return
      updates.automatic().then(result => {
        if (!result || quitting || !store.value.preferences.autoUpdate) return
        notify('update', result)
        notify('notice', '发现 LinkDesk v' + result.available + '，可在连接设置中安装。')
      }).catch(() => report('check-update', 'UPDATE_FAILED'))
    }
    check()
    const timer = setInterval(check, 6 * 60 * 60 * 1000)
    app.once('will-quit', () => clearInterval(timer))
  }
}

app.setName(productName)
if (features.windows) app.setAppUserModelId('LinkDesk.Desktop')
if (!app.requestSingleInstanceLock()) app.quit()
else {
  if (features.appMenu) app.on('activate', focusHome)
  app.on('second-instance', focusHome)
  app.whenReady().then(launch).catch(/** @param {unknown} error */ error => {
    diagnostics?.report('startup', 'OPERATION_FAILED')
    dialog.showErrorBox(productName + ' 无法启动', error instanceof Error ? error.message : '启动失败，请重试。')
    app.quit()
  })
}
app.on('before-quit', event => {
  if (drained) return
  if (quitting) return event.preventDefault()
  if (windows?.unfinished()) {
    const response = dialog.showMessageBoxSync({
      type:'question', message:'有未完成的操作，确定退出 LinkDesk？',
      detail:'未发送的草稿将丢失，正在进行的文件操作会中断。',
      buttons:['继续操作','仍然退出'], defaultId:0, cancelId:0, noLink:true
    })
    if (response !== 1) { event.preventDefault(); return }
  }
  quitting = true
  scan?.close()
  stopWatchingDisplays?.()
  devices?.close()
  if (!sessions && !diagnostics) { drained = true; return }
  event.preventDefault()
  const ending = sessions?.shutdown() ?? Promise.resolve()
  ending
    .catch(() => diagnostics?.report('shutdown', 'OPERATION_FAILED'))
    .then(() => diagnostics?.flush())
    .finally(() => {
      drained = true
      app.quit()
    })
})
