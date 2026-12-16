import type { Device, DeviceRequest } from './device.ts'
import type { Preferences, Settings } from './settings.ts'
import type { Session } from './session.ts'

export type PingSample = {
  at: number
  ms: number | null
  error: 'timeout' | 'failed' | null
}

export type Ping = PingSample & {
  level: 'idle' | 'good' | 'fair' | 'slow' | 'failed'
  samples: PingSample[]
  failures: number
  avg: number | null
  jitter: number | null
  min: number | null
  max: number | null
  checking: boolean
  backup: boolean
  auto: boolean
}

// Measurements belong to a live snapshot, never to a saved profile or an edit request.
export type RecentDevice = Device & { ping?: Ping }
export type HomeSession = Session & { ping: Ping }

export type Snapshot = {
  productName: string
  version: string
  devices: Pick<Device, 'id' | 'name' | 'host' | 'port'>[]
  recent: RecentDevice[]
  problem: string
  preferences: Preferences
  scenes: Record<Settings['scene'], Settings>
  sessions: HomeSession[]
  active: HomeSession | null
  passwordStorage: boolean
}

export type FailureCode = 'INVALID_REQUEST' | 'INVALID_RESPONSE' | 'CONNECTION_FAILED' | 'CONNECTION_TIMEOUT' | 'AUTH_FAILED' |
  'SESSION_CLOSED' | 'ENGINE_EXITED' | 'TRANSFER_FAILED' | 'STORAGE_ERROR' | 'UPDATE_FAILED' |
  'CANCELLED' | 'WINDOW_EXITED' | 'OPERATION_FAILED'
export type Failure = { error: string; code?: FailureCode }

type Update = { available?: string; message?: string; launched?: boolean }
type Actions = {
  snapshot: [undefined, Snapshot]
  refresh: [undefined, void]
  saveDevice: [DeviceRequest, { id: string; passwordSaved: boolean; message?: string }]
  connect: [DeviceRequest, void]
  favorite: [string, void]
  forget: [string, void]
  forgetPassword: [string, void]
  clearPasswords: [undefined, void]
  settings: [Partial<Preferences>, void]
  focusViewer: [string | null, void]
  testPing: [string, { ping: Ping }]
  wake: [string, { message: string }]
  checkUpdate: [boolean, Update]
  installUpdate: [undefined, Update]
}
export type Name = keyof Actions
export type Args<K extends Name> = Actions[K][0] extends undefined ? [] : [Actions[K][0]]
export type Output<K extends Name> = Actions[K][1]
export type DesktopApi = {
  [K in Name]: (...args: Args<K>) => Promise<Output<K> | Failure>
} & {
  platform: string
  onDevices: (fn: (value: Snapshot) => void) => () => void
  onNotice: (fn: (value: string) => void) => () => void
}
