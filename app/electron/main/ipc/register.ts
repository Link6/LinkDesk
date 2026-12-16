import electron from 'electron'
import { pathToFileURL } from 'node:url'
import type { Actions } from '../../../../contracts/channels.ts'
import type { DeviceService } from '../application/device-service.ts'
import type { SessionManager } from '../application/session-manager.ts'
import type { Diagnostics } from '../diagnostics.ts'
import type { WindowEntry as Entry } from '../windows/types.ts'
import type { createWindowManager } from '../windows/window-manager.cjs'
import { desktopFeatures } from '../connection/runtime.cjs'
import { wake } from '../connection/network.cjs'
import { accepts, failure } from './requests.ts'
import { validReply } from './replies.ts'
import { deviceRequest } from './values.ts'

type Dependencies = {
  features: ReturnType<typeof desktopFeatures>
  home: Electron.BrowserWindow
  page: string
  scan(): void
  windows: Pick<ReturnType<typeof createWindowManager>, 'get' | 'mini' | 'secondDisplay' | 'fileAction'>
  sessions: SessionManager
  devices: DeviceService
  updates: ReturnType<typeof import('../updates/manager.ts').desktopUpdates>
  report?: Diagnostics['report']
}
type ViewerChannel = Extract<keyof Actions, `viewer-${string}`>
type HomeChannel = Exclude<keyof Actions, ViewerChannel>
type Reply<K extends keyof Actions> = Awaited<ReturnType<Actions[K]>>
// Handlers may omit an empty acknowledgement. Data-bearing results are required.
type Result<K extends keyof Actions> = Reply<K> | ({} extends Reply<K> ? void : never)
type Handler<K extends keyof Actions, C> = (
  value: Parameters<Actions[K]>[0], context: C
) => Result<K> | Promise<Result<K>>

function senderUrl(event: Electron.IpcMainInvokeEvent, win?: Electron.BrowserWindow) {
  if (!win || win.isDestroyed() || event.sender !== win.webContents ||
      !event.senderFrame || event.senderFrame !== win.webContents.mainFrame) throw Error('无效窗口。')
  return event.senderFrame.url
}

export function registerActions(
  { features, home, page, scan, windows, sessions, devices, updates, report }: Dependencies,
  registry: Pick<Electron.IpcMain, 'handle'> = electron.ipcMain
) {
  const { platform, windows: isWindows, nativeFullScreen } = features
  const { setOptions, status, tabs, switchTo, deviceAction } = sessions
  const { snapshot, testPing, saveOffline } = devices
  const { mini, secondDisplay } = windows
  function bind<K extends keyof Actions, C>(
    name: K, resolve: (event: Electron.IpcMainInvokeEvent) => C, handler: Handler<K, C>
  ) {
    registry.handle(name, async (event, ...args: unknown[]) => {
      const context = resolve(event)
      if (!accepts(name, args)) {
        report?.(name, 'INVALID_REQUEST')
        return { code:'INVALID_REQUEST', error:'请求参数无效，请重试。' }
      }
      try {
        const reply = await handler(args[0], context)
        const result = reply === undefined ? {} : reply
        if (validReply(name, result)) return result
        report?.(name, 'INVALID_RESPONSE')
        return { code:'INVALID_RESPONSE', error:'操作结果无效，请重试。' }
      }
      catch (err) {
        const result = failure(name, err)
        report?.(name, result.code)
        return result
      }
    })
  }
  function handle<K extends HomeChannel>(name: K, handler: Handler<K, void>) {
    bind(name, event => {
      if (senderUrl(event, home) !== pathToFileURL(page).href) throw Error('无效页面。')
    }, handler)
  }
  function viewer<K extends ViewerChannel>(name: K, handler: Handler<K, Entry>) {
    bind(name, event => {
      const entry = windows.get(event.sender.id)
      if (!entry) throw Error('无效窗口。')
      if (new URL(senderUrl(event, entry.win)).origin !== entry.c.engine.origin) throw Error('无效页面。')
      return entry
    }, handler)
  }

  handle('snapshot', snapshot)
  handle('refresh', () => scan())
  handle('focus-viewer', switchTo)
  handle('wake', wake)
  handle('test-ping', testPing)
  handle('check-update', source => updates.check(source))
  handle('install-update', () => updates.install())
  handle('forget-password', devices.forgetPassword)
  handle('clear-passwords', devices.clearPasswords)
  for (const action of ['favorite', 'forget'] as const) {
    handle(action, id => devices.edit(id, action))
  }
  handle('settings', devices.settings)
  handle('save-device', input => deviceAction(deviceRequest(input), saveOffline))
  handle('connect', input => deviceAction(deviceRequest(input)))
  viewer('viewer-init', (_, { c, secondary, win, files }) => ({
    transfer:files.summary(),
    ...c.active, ...c.options, virtualDisplay: c.virtualDisplay, secondary, backup: c.backup, ping: c.monitor.snapshot(), sessions: tabs(),
    platform, nativeFull: nativeFullScreen && win.isFullScreen(),
    input: { ...c.input, mode: c.options.keyMode }, windows: isWindows
  }))
  viewer('viewer-smart-keys', (enabled, { c }) => setOptions(c, { keyMode: enabled ? (c.input?.mode && c.input.mode !== 'native' ? c.input.mode : 'office') : 'native' }))
  viewer('viewer-input', (input, { c }) => setOptions(c, { keyMode: input.mode }, input))
  viewer('viewer-settings', (patch, { c }) => setOptions(c, patch))
  viewer('viewer-status', (data,entry) => {
    if (!entry.secondary && data.status === 'connected' && entry.c.active.status !== 'connected') {
      entry.files.primeRemote()
    }
    return status(data,entry)
  })
  viewer('viewer-switch', switchTo)
  viewer('viewer-display', (n, { c, secondary }) => { if (n === 2 && !secondary) return secondDisplay(c) })
  if (nativeFullScreen) {
    viewer('viewer-exit-fullscreen', (_, { win }) => { if (win.isFullScreen()) win.setFullScreen(false) })
  }
  // Restore native shortcuts whenever local UI receives focus.
  viewer('viewer-remote-focus', (remote, { win, modifiers }) => {
    win.webContents.setIgnoreMenuShortcuts(remote === true)
    modifiers?.(remote === true)
  })
  viewer('viewer-mini', (enabled, entry) => mini(entry, !!enabled))
  viewer('viewer-draft', (value, entry) => { entry.draft = value === true })
  // Keep the copy in the main process even when the user immediately switches
  // to Explorer. A background renderer must not be needed to start FileCopy.
  viewer('viewer-remote-copy', async ({since,menu}, entry) => {
    const { token } = await entry.files.inspectRemote(since,menu)
    if (!token) return {}
    const { message } = await windows.fileAction(entry,{type:'copyRemote',token})
    return { message }
  })
  viewer('viewer-clipboard-files', (_, entry) => {
    if (entry.c.options.clipboard === 'off' || !entry.win.isFocused()) return {}
    return entry.files.inspectPaste()
  })
  viewer('viewer-files', (data, entry) => {
    if (entry.c.options.clipboard === 'off' && ['paste','copyRemote','imageIn','imageOut'].includes(data.type)) {
      throw Error('剪贴板已关闭，请使用「发送文件」。')
    }
    return windows.fileAction(entry, data)
  })
  viewer('viewer-time', async (_, { c }) => ({ ping: await c.monitor.check() }))
  viewer('viewer-close', (_, { win }) => win.close())
}
