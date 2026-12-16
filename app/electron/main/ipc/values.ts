import type { DevicePayload, DeviceRequest } from '../../../../contracts/device.ts'
import type { SessionStatus } from '../../../../contracts/session.ts'
import type { Preferences, Settings } from '../../../../contracts/settings.ts'
import type { InputSettings } from '../application/storage.ts'
import { endpoint, isMode } from '../connection/endpoint.ts'
import { overrides, preferences } from '../../../shared/device-options.cjs'

export type Guard<T> = (value: unknown) => value is T
export const row = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && Object.prototype.toString.call(value) === '[object Object]'
export const bool = (value: unknown) => typeof value === 'boolean'
export const string = (value: unknown) => typeof value === 'string'
export const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
export const id = (value: unknown): value is string => string(value) && !!value && value.length <= 320
export const port = (value: unknown): value is number => finite(value) && Number.isInteger(value) && value >= 1 && value <= 65535

export function optional<T>(check: Guard<T>): Guard<T | undefined> {
  return (value): value is T | undefined => value === undefined || check(value)
}
export function arrayOf<T>(check: Guard<T>): Guard<T[]> {
  return (value): value is T[] => {
    if (!Array.isArray(value)) return false
    for (const item of value) if (!check(item)) return false
    return true
  }
}

// Validate optional fields too. A new property in a contract requires a check.
export function shape<T extends object>(fields: { [K in keyof T]-?: Guard<T[K]> }): Guard<T> {
  return (value): value is T => {
    if (!row(value)) return false
    for (const key in fields) if (!fields[key](value[key])) return false
    return Object.keys(value).every(key => Object.hasOwn(fields, key))
  }
}

export function settings(value: unknown): value is Partial<Settings> {
  if (!row(value)) return false
  const valid: Record<string, unknown> = overrides(value)
  return Object.entries(value).every(([key, v]) => Object.hasOwn(valid, key) && valid[key] === v)
}
const defaults = preferences()
export function globalSettings(value: unknown): value is Partial<Preferences> {
  return row(value) && Object.entries(value).every(([key, v]) => Object.hasOwn(defaults, key) && bool(v))
}

const textFields = ['name','username','password','backupHost','wakeMac'] as const
const flags = ['savePassword','useSavedPassword','confirmPasswordReset','autoBackup','useBackup','manualAddress'] as const
export function device(value: unknown): value is DevicePayload {
  if (!row(value) || !string(value.host) || !value.host.trim() || !port(value.port) || !isMode(value.mode)) return false
  if (value.mode !== 'vnc' && !(string(value.username) && value.username.trim())) return false
  return optional(id)(value.id) && optional(port)(value.backupPort) &&
    optional(settings)(value.options) && optional(settings)(value.aliasDefaults) &&
    textFields.every(key => optional(string)(value[key])) && flags.every(key => optional(bool)(value[key])) &&
    optional(bool)(value.favorite) && ['lastUsed','lastSaved','lastConnected'].every(key => optional(finite)(value[key]))
}

// Usage metadata, keyboard bindings and transfer destinations belong to the
// stored profile. Do not forward unrecognized renderer fields into the store.
export function deviceRequest(value: DevicePayload): DeviceRequest {
  const request: DeviceRequest = endpoint(value)
  for (const key of ['id','backupPort','options','aliasDefaults','password','backupHost','wakeMac', ...flags] as const) {
    if (value[key] !== undefined) Object.assign(request, { [key]: value[key] })
  }
  return request
}

export const keyMode = (value: unknown): value is Settings['keyMode'] => settings({ keyMode:value })
export const bindings = arrayOf(shape<InputSettings['bindings'][number]>({ from:string, to:arrayOf(string) }))
export const gestures = shape<InputSettings['gestures']>({ left:string, right:string, up:string, down:string })
export const input = shape<InputSettings>({
  mode:keyMode, quick:arrayOf(string), bindings, gestures, gestureEnabled:bool
})
const phases: Record<SessionStatus['status'], true> = {
  connecting:true, connected:true, waiting:true, reconnecting:true, failed:true, disconnected:true
}
export const phase = (value: unknown): value is SessionStatus['status'] => string(value) && Object.hasOwn(phases, value)
export const detail = (value: unknown) => value === undefined || value === null || string(value)
export const status = shape<SessionStatus>({ status:phase, detail })
