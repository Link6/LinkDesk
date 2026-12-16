import type { Failure, FailureCode } from '../../../../contracts/ipc.ts'
import type { Actions } from '../../../../contracts/channels.ts'
import type { FileRequest } from '../../../../contracts/viewer-ui.ts'
import type { Phase } from '../../../../contracts/viewer.ts'
import { overrides, preferences } from '../../../shared/device-options.cjs'
import { isFailureCode } from '../../../shared/failure.cjs'

type Row = Record<string, unknown>
type Check = (value: unknown) => boolean
const row = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value)
const bool = (value: unknown) => typeof value === 'boolean'
const string = (value: unknown): value is string => typeof value === 'string'
const list = (value: unknown) => Array.isArray(value) && value.every(string)
const id = (value: unknown) => string(value) && !!value && value.length <= 320
const focus = (value: unknown) => value === null || id(value)
const port = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535

// Use the same choices as the editor and the store. The store can ignore a
// stale setting on disk, but an invalid live patch must not partially apply.
function settings(value: unknown) {
  if (!row(value)) return false
  const valid: Row = overrides(value)
  return Object.entries(value).every(([key, v]) => Object.hasOwn(valid, key) && valid[key] === v)
}
const defaults = preferences()
function globalSettings(value: unknown) {
  return row(value) && Object.entries(value).every(([key, v]) => Object.hasOwn(defaults, key) && bool(v))
}

function device(value: unknown) {
  if (!row(value) || !string(value.host) || !value.host.trim() || !port(value.port) ||
      !string(value.mode) || !['ard', 'ard-high-performance', 'rdp', 'vnc'].includes(value.mode)) return false
  if (value.mode !== 'vnc' && !(string(value.username) && value.username.trim())) return false
  return (value.id === undefined || id(value.id)) &&
    (value.backupPort === undefined || port(value.backupPort)) &&
    (value.options === undefined || settings(value.options)) &&
    (value.aliasDefaults === undefined || settings(value.aliasDefaults)) &&
    ['name','username','password','backupHost','wakeMac'].every(key => value[key] === undefined || string(value[key])) &&
    ['savePassword','useSavedPassword','confirmPasswordReset','autoBackup','useBackup','manualAddress']
      .every(key => value[key] === undefined || bool(value[key]))
}

function input(value: unknown) {
  if (!row(value) || !settings({ keyMode:value.mode }) || !list(value.quick) ||
      !bool(value.gestureEnabled) || !Array.isArray(value.bindings)) return false
  const gestures = value.gestures
  return row(gestures) && ['left','right','up','down'].every(key => string(gestures[key])) &&
    value.bindings.every(binding => row(binding) && string(binding.from) && list(binding.to))
}
const fileActions: Record<FileRequest['type'], Check> = {
  send: noPayload, folder: noPayload, cancel: noPayload, forget: noPayload,
  receive: noPayload, imageOut: noPayload, imageIn: noPayload,
  drop: v => row(v) && list(v.files) && v.token === undefined,
  paste: v => row(v) && (v.token === undefined || string(v.token)) && v.files === undefined
}
function noPayload(v: unknown) {
  return row(v) && v.files === undefined && v.token === undefined
}
function files(v: unknown) {
  return row(v) && string(v.type) && Object.hasOwn(fileActions, v.type) &&
    fileActions[v.type as FileRequest['type']](v)
}
const phases: Record<Phase, true> = {
  connecting:true, connected:true, waiting:true, reconnecting:true, failed:true, disconnected:true
}
function status(v: unknown) {
  return row(v) && string(v.status) && Object.hasOwn(phases, v.status) && (v.detail == null || string(v.detail))
}

// A null entry means the channel accepts zero arguments.
type Checks = { [K in keyof Actions]: Parameters<Actions[K]> extends [] ? null : Check }
export const requests: Checks = {
  snapshot:null, refresh:null, 'save-device':device, connect:device, favorite:id, forget:id,
  'forget-password':id, 'clear-passwords':null, settings:globalSettings, 'focus-viewer':focus,
  'test-ping':id, wake:string, 'check-update':bool, 'install-update':null,
  'viewer-init':null, 'viewer-smart-keys':bool, 'viewer-input':input, 'viewer-settings':settings,
  'viewer-status':status, 'viewer-switch':focus, 'viewer-display':v => v === 2,
  'viewer-exit-fullscreen':null, 'viewer-remote-focus':bool, 'viewer-mini':bool,
  'viewer-draft':bool, 'viewer-clipboard-files':null, 'viewer-files':files,
  'viewer-time':null, 'viewer-close':null
}

export function accepts(channel: keyof Actions, args: unknown[]) {
  const check = requests[channel]
  return check === null ? args.length === 0 : args.length === 1 && check(args[0])
}

// Codes describe the operation or a known error. Never parse translated text.
function classify(channel: keyof Actions, cause: unknown): FailureCode {
  const code = row(cause) ? cause.code : undefined
  if (isFailureCode(code)) return code
  if (row(cause) && cause.name === 'AbortError') return 'CANCELLED'
  switch (code) {
    case 'ETIMEDOUT': return 'CONNECTION_TIMEOUT'
    case 'ABORT_ERR': return 'CANCELLED'
    case 'EACCES': case 'ENOSPC': case 'EROFS': return 'STORAGE_ERROR'
  }
  switch (channel) {
    case 'viewer-files': case 'viewer-clipboard-files': return 'TRANSFER_FAILED'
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
  if (row(cause) && typeof cause.syscall === 'string') {
    return { code, error:code === 'STORAGE_ERROR' ? '无法访问本地数据，请检查权限和可用空间。' : '操作失败，请重试。' }
  }
  return { code, error:cause instanceof Error && cause.message || '操作失败，请重试。' }
}
