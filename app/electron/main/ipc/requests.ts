import type { Failure, FailureCode } from '../../../../contracts/ipc.ts'
import type { Actions } from '../../../../contracts/channels.ts'
import type { FileRequest } from '../../../../contracts/viewer-ui.ts'
import { isFailureCode } from '../../../shared/failure.cjs'
import { type Guard, arrayOf, bool, device, globalSettings, id, input, optional, row, settings, status, string } from './values.ts'

const focus = (value: unknown): value is string | null => value === null || id(value)
const paths = arrayOf(string)
const token = optional(string)
const coordinate = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && Math.abs(v) <= 0x7fffffff
const fraction = (v: unknown) => typeof v === 'number' && v >= 0 && v < 1
const surfacePoint = (point: unknown) => point === undefined || (row(point) && fraction(point.x) && fraction(point.y))
const fileActions: Record<FileRequest['type'], (value: Record<string, unknown>) => boolean> = {
  send: noPayload, folder: noPayload, cancel: noPayload, forget: noPayload,
  receive: noPayload, imageOut: noPayload, imageIn: noPayload,
  dragOut: value => id(value.token) && value.point === undefined && value.files === undefined,
  dragEnd: value => id(value.token) && value.files === undefined &&
    (value.point === undefined || (row(value.point) && coordinate(value.point.x) && coordinate(value.point.y))),
  drop: value => paths(value.files) && value.token === undefined && surfacePoint(value.point),
  copyRemote: noPayload,
  paste: value => token(value.token) && value.files === undefined && surfacePoint(value.point)
}
function noPayload(value: Record<string, unknown>) {
  return value.files === undefined && value.token === undefined && value.point === undefined
}
function fileAction(value: unknown): value is FileRequest['type'] {
  return string(value) && Object.hasOwn(fileActions, value)
}
function files(value: unknown): value is FileRequest {
  return row(value) && fileAction(value.type) && fileActions[value.type](value)
}

// Check both arity and the narrowed argument type of each channel.
type Checks = { [K in keyof Actions]: Parameters<Actions[K]> extends [] ? null : Guard<Parameters<Actions[K]>[0]> }
export const requests: Checks = {
  snapshot:null, refresh:null, 'save-device':device, connect:device, favorite:id, forget:id,
  'forget-password':id, 'clear-passwords':null, settings:globalSettings, 'focus-viewer':focus,
  'test-ping':id, wake:string, 'check-update':v => v === 'github' || v === 'directory' || v === 'choose', 'install-update':null,
  'viewer-init':null, 'viewer-smart-keys':bool, 'viewer-input':input, 'viewer-settings':settings,
  'viewer-status':status, 'viewer-switch':focus, 'viewer-display':v => v === 2,
  'viewer-exit-fullscreen':null, 'viewer-remote-focus':bool, 'viewer-mini':bool,
  'viewer-draft':bool, 'viewer-clipboard-files':null, 'viewer-files':files,
  'viewer-remote-copy':(value): value is {since:number;menu:boolean} =>
    row(value) && bool(value.menu) && typeof value.since === 'number' && Number.isSafeInteger(value.since) && value.since > 0,
  'viewer-time':null, 'viewer-close':null
}

export function accepts<K extends keyof Actions>(channel: K, args: unknown[]): args is Parameters<Actions[K]> {
  const check = requests[channel]
  return check === null ? args.length === 0 : args.length === 1 && check(args[0])
}

// Codes describe the operation or a known error. Never parse translated text.
function classify(channel: keyof Actions, cause: unknown): FailureCode {
  const error = cause && typeof cause === 'object' ? cause : undefined
  const code = error && 'code' in error ? error.code : undefined
  if (isFailureCode(code)) return code
  if (error && 'name' in error && error.name === 'AbortError') return 'CANCELLED'
  switch (code) {
    case 'ETIMEDOUT': return 'CONNECTION_TIMEOUT'
    case 'ABORT_ERR': return 'CANCELLED'
    case 'EACCES': case 'ENOSPC': case 'EROFS': return 'STORAGE_ERROR'
  }
  switch (channel) {
    case 'viewer-files': case 'viewer-remote-copy': case 'viewer-clipboard-files': return 'TRANSFER_FAILED'
    case 'save-device': case 'settings': case 'forget': case 'favorite':
    case 'forget-password': case 'clear-passwords':
    case 'viewer-settings': case 'viewer-smart-keys': case 'viewer-input': return 'STORAGE_ERROR'
    case 'check-update': case 'install-update': return 'UPDATE_FAILED'
    case 'connect': case 'wake': case 'test-ping': return 'CONNECTION_FAILED'
    default: return 'OPERATION_FAILED'
  }
}

export function failure(channel: keyof Actions, cause: unknown): Required<Failure> {
  const code = classify(channel, cause)
  if (cause && typeof cause === 'object' && 'syscall' in cause && typeof cause.syscall === 'string') {
    return { code, error:code === 'STORAGE_ERROR' ? '无法访问本地数据，请检查权限和可用空间。' : '操作失败，请重试。' }
  }
  return { code, error:cause instanceof Error && cause.message || '操作失败，请重试。' }
}
