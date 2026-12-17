import type { DevicePayload } from './device.ts'
import type { FileDialogApi } from './file-dialog.ts'
import type { DesktopApi, Failure, Name, Ping, Snapshot, Update } from './ipc.ts'
import type { Session, SessionStatus } from './session.ts'
import type { Settings } from './settings.ts'
import type { TransferProgress, TransferTarget, ViewerApi, ViewerConfig } from './viewer-ui.ts'

// IPC channel names are private to the Electron adapter. Derive arguments
// and results from the same APIs used by the independent React preview.
type HomeMethod = {
  snapshot: 'snapshot'
  refresh: 'refresh'
  'save-device': 'saveDevice'
  connect: 'connect'
  favorite: 'favorite'
  forget: 'forget'
  'forget-password': 'forgetPassword'
  'clear-passwords': 'clearPasswords'
  settings: 'settings'
  'focus-viewer': 'focusViewer'
  'test-ping': 'testPing'
  wake: 'wake'
  'check-update': 'checkUpdate'
  'install-update': 'installUpdate'
}
type Home = {
  [K in keyof HomeMethod]: K extends 'connect' | 'save-device'
    ? (device: DevicePayload) => ReturnType<DesktopApi[HomeMethod[K]]>
    : DesktopApi[HomeMethod[K]]
}
type Ack = Promise<Partial<Failure>>
type Viewer = {
  'viewer-init': () => Promise<ViewerConfig | Failure>
  'viewer-smart-keys': ViewerApi['setSmart']
  'viewer-input': ViewerApi['saveInput']
  'viewer-settings': ViewerApi['save']
  'viewer-status': (state: SessionStatus) => Ack
  'viewer-switch': (...args: Parameters<ViewerApi['switchSession']>) => Ack
  'viewer-display': (display: 2) => Ack
  'viewer-exit-fullscreen': ViewerApi['exitFullscreen']
  'viewer-remote-focus': (remote: boolean) => Ack
  'viewer-mini': ViewerApi['setMini']
  'viewer-draft': (present: boolean) => Ack
  'viewer-remote-copy': (gesture: {since:number;menu:boolean}) => Promise<{ message?: string } & Partial<Failure>>
  'viewer-clipboard-files': () => Promise<{ token?: string } & Partial<Failure>>
  'viewer-files': ViewerApi['files']
  'viewer-time': ViewerApi['time']
  'viewer-close': () => Ack
}
type Dialog = {
  'files:info': FileDialogApi['details']
  'files:choose': FileDialogApi['choose']
}
export type Actions = Home & Viewer
export type HomeInvoke = <K extends keyof Home>(channel: K, ...args: Parameters<Home[K]>) => Promise<Awaited<ReturnType<Home[K]>>>
export type ViewerInvoke = <K extends keyof Viewer>(channel: K, ...args: Parameters<Viewer[K]>) => Promise<Awaited<ReturnType<Viewer[K]>>>
export type DialogInvoke = <K extends keyof Dialog>(channel: K, ...args: Parameters<Dialog[K]>) => Promise<Awaited<ReturnType<Dialog[K]>>>
export type DialogSend = (channel: 'files:answer', ...args: Parameters<FileDialogApi['answer']>) => void
export type HomeEvents = { devices: Snapshot; notice: string; update: Update }
export type ViewerEvents = {
  notice: [string]
  preferences: [Settings, ViewerConfig['input']?]
  sessions: [Session[]]
  ping: [Ping]
  'file-target': [TransferTarget]
  'file-drag-start': []
  'file-progress': [TransferProgress]
  'file-paste-state': [string]
  'viewer-fullscreen': [boolean]
  'viewer-ended': []
  'viewer-modifiers-ready': []
  'viewer-modifiers-stopped': []
  'viewer-modifiers-failed': []
}
export type ViewerListen = <K extends keyof ViewerEvents>(
  channel: K, listener: (event: unknown, ...args: ViewerEvents[K]) => void
) => void

// Adding a public method must also add a channel mapping.
type Complete<T extends never> = T
export type MissingHomeChannels = Complete<Exclude<Name, HomeMethod[keyof HomeMethod]>>
