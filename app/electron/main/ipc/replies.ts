import type { Actions } from '../../../../contracts/channels.ts'
import type { FileDialogDetails } from '../../../../contracts/file-dialog.ts'
import type { Failure, HomeSession, Output, Ping, PingSample, RecentDevice, Snapshot } from '../../../../contracts/ipc.ts'
import type { Session } from '../../../../contracts/session.ts'
import type { Preferences, Settings } from '../../../../contracts/settings.ts'
import type { TransferTarget, ViewerConfig } from '../../../../contracts/viewer-ui.ts'
import { isMode } from '../connection/endpoint.ts'
import { isFailureCode } from '../../../shared/failure.cjs'
import {
  type Guard, arrayOf, bindings, bool, detail, finite, gestures, id, keyMode,
  optional, phase, port, row, settings, shape, string
} from './values.ts'

const latency = (value: unknown) => value === null || finite(value)
const sample = {
  at:finite, ms:latency,
  error:(value: unknown) => value === null || value === 'failed' || value === 'timeout'
}
const ping = shape<Ping>({
  ...sample, samples:arrayOf(shape<PingSample>(sample)),
  level:value => value === 'idle' || value === 'good' || value === 'fair' || value === 'slow' || value === 'failed',
  failures:finite, avg:latency, jitter:latency, min:latency, max:latency,
  checking:bool, backup:bool, auto:bool
})

// Read enum values from the same rule used for incoming patches and disk profiles.
function choice<K extends keyof Settings>(key: K): Guard<Settings[K]> {
  return (value): value is Settings[K] => settings({ [key]:value })
}
const options = {
  scene:choice('scene'), zoom:choice('zoom'), glass:choice('glass'), clipboard:choice('clipboard'),
  quality:choice('quality'), keyMode, smartKeys:bool, autoStart:bool, mini:bool, fullscreen:bool, audio:bool,
  virtualDisplay:optional(bool), resolution:optional(choice('resolution'))
}
const complete = shape<Settings>(options)
const scenes = shape<Snapshot['scenes']>({
  default:complete, office:complete, coding:complete, video:complete, travel:complete, watch:complete
})
const preferences = shape<Preferences>({ smartKeys:bool, autoStart:bool, fullscreen:bool, autoUpdate:bool, autoPing:bool })
const remote = { id, name:string, host:string, mode:isMode }
const session = { ...remote, status:phase, detail }
const homeSession = shape<HomeSession>({ ...session, ping })
const recent = shape<RecentDevice>({
  ...remote, port, username:string, backupHost:optional(string), backupPort:optional(port),
  autoBackup:optional(bool), manualAddress:optional(bool), wakeMac:optional(string), options:optional(settings),
  favorite:optional(bool), lastSaved:optional(finite), lastConnected:optional(finite), lastUsed:optional(finite),
  passwordSaved:optional(bool), ping:optional(ping)
})
export const snapshot = shape<Snapshot>({
  productName:string, version:string, problem:string, passwordStorage:bool, preferences, scenes,
  devices:arrayOf(shape<Snapshot['devices'][number]>({ id, name:string, host:string, port })),
  recent:arrayOf(recent), sessions:arrayOf(homeSession), active:value => value === null || homeSession(value)
})

const directory = (value: unknown) => value === 'Downloads' || value === 'Desktop' || value === '.'
export const fileDetails = shape<FileDialogDetails>({
  name:string, host:string, mode:isMode, username:string, files:arrayOf(string), bytes:finite, port,
  method:value => value === 'sftp' || value === 'shared', folder:string, directory, cached:bool, canRemember:bool
})
const destination = {
  folder:optional(string),
  directory:optional(directory),
  method:optional(value => value === 'sftp' || value === 'shared' || value === '')
}
const viewer = shape<ViewerConfig>({
  ...options, ...remote, status:optional(phase), detail, platform:string, windows:bool, secondary:optional(bool),
  nativeFull:optional(bool), backup:optional(bool), sessions:optional(arrayOf(shape<Session>(session))),
  input:optional(shape<NonNullable<ViewerConfig['input']>>({
    mode:optional(keyMode), quick:optional(arrayOf(string)), bindings:optional(bindings),
    gestures:optional(gestures), gestureEnabled:optional(bool)
  })),
  transfer:optional(shape<TransferTarget>({ ...destination, cached:bool })), ping:optional(ping)
})

type Success<K extends keyof Actions> = Exclude<Awaited<ReturnType<Actions[K]>>, Failure | void>
type Replies = { [K in keyof Actions]: Guard<Success<K>> }
const ack = shape<Record<string, never>>({})
const update = shape<Output<'checkUpdate'>>({ message:string, available:optional(string), launched:optional(bool) })
const timing = shape<Output<'testPing'>>({ ping })
const failure = shape<Required<Failure>>({ error:string, code:isFailureCode })
const replies: Replies = {
  snapshot, refresh:ack, connect:ack, favorite:ack, forget:ack, 'forget-password':ack, 'clear-passwords':ack,
  settings:ack, 'focus-viewer':ack, 'test-ping':timing, 'check-update':update, 'install-update':update,
  'save-device':shape<Output<'saveDevice'>>({ id, passwordSaved:bool, message:optional(string) }),
  wake:shape<Output<'wake'>>({ message:string }),
  'viewer-init':viewer, 'viewer-smart-keys':ack, 'viewer-input':ack, 'viewer-settings':ack,
  'viewer-status':ack, 'viewer-switch':ack, 'viewer-display':ack, 'viewer-exit-fullscreen':ack,
  'viewer-remote-focus':ack, 'viewer-draft':ack, 'viewer-close':ack, 'viewer-time':timing,
  'viewer-mini':shape<{ mini:boolean; warning?:string }>({ mini:bool, warning:optional(string) }),
  'viewer-remote-copy':shape<{ message?:string }>({ message:optional(string) }),
  'viewer-clipboard-files':shape<{ token?:string }>({ token:optional(string) }),
  'viewer-files':shape<Partial<TransferTarget> & { message?:string }>({
    ...destination, cached:optional(bool), message:optional(string)
  })
}

export function validReply(channel: keyof Actions, value: unknown) {
  return row(value) && ('error' in value ? failure(value) : replies[channel](value))
}
