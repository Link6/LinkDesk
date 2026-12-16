import type { Device, DeviceRequest, Endpoint } from '../../../../../contracts/device.ts'
import type { Settings } from '../../../../../contracts/settings.ts'
import { sameHost } from '../../services/address.js'
import { type AddressFields, endpoint, matches, routeSettings } from './deviceValidation.ts'

export function capabilities(mode: Endpoint['mode'], macHost: boolean) {
  return { noAudio: !['ard-high-performance', 'rdp'].includes(mode), noKeys: macHost || !mode.startsWith('ard') }
}

function editableOptions(mode: Endpoint['mode'], macHost: boolean) {
  const { noAudio, noKeys } = capabilities(mode, macHost)
  const keys: (keyof Settings)[] = ['scene','glass','zoom','quality','clipboard','autoStart','fullscreen','mini']
  if (mode === 'ard') keys.push('virtualDisplay', 'resolution')
  if (!noKeys) keys.push('keyMode')
  if (!noAudio) keys.push('audio')
  return keys
}

export function selectedOptions(mode: Endpoint['mode'], macHost: boolean, options: Settings, defaults: Settings) {
  const patch: Partial<Settings> = {}
  function copy<K extends keyof Settings>(key: K) {
    const baseline = key === 'scene' ? 'default' : defaults[key]
    if (options[key] !== baseline) patch[key] = options[key]
  }
  for (const key of editableOptions(mode, macHost)) copy(key)
  return patch
}

type Fields = AddressFields & {
  alias: string; wakeMac: string; backup: string; useBackup: boolean; autoBackup: boolean
}
export function deviceDraft(fields: Fields, macHost: boolean, options: Settings, defaults: Settings,
  edited?: ReadonlySet<keyof Settings>): DeviceRequest {
  const target = endpoint(fields)
  const patch = selectedOptions(target.mode, macHost, options, defaults)
  const draft: DeviceRequest = {
    ...target,
    name: fields.alias.trim() || target.host,
    ...routeSettings(fields.wakeMac, fields.backup, fields.useBackup, fields.autoBackup, target.port),
    options: patch
  }
  // Only the main process knows whether this target resolves to another saved
  // profile. A deliberate choice matching the preset must still override it.
  if (edited?.size) {
    const keys = editableOptions(target.mode, macHost).filter(key => edited.has(key) && !Object.hasOwn(patch, key))
    if (keys.length) draft.aliasDefaults = Object.fromEntries(keys.map(key => [key, options[key]]))
  }
  return draft
}

type Submission = {
  selected: Partial<Device>
  previous?: Device
  saving: boolean
  confirmed: boolean
  useBackup: boolean
  passwordStorage: boolean
  typed: boolean
  remember: boolean
}
type Plan =
  | { action: 'confirm'; name: string; savePassword: boolean }
  | { action: 'saveDevice' | 'connect'; device: DeviceRequest }

// Decide what can be submitted without reading a form or handling the password itself.
export function planSubmission(draft: DeviceRequest, input: Submission): Plan {
  const { selected, previous, saving, confirmed, useBackup, passwordStorage, typed, remember } = input
  const savePassword = passwordStorage && typed && !useBackup && remember
  const sameAddress = selected.host && sameHost(draft.host, selected.host) && selected.port === draft.port
  const saved = previous?.passwordSaved && matches(previous, draft)
  const device = { ...draft }
  if (saving) {
    if (selected.id) {
      device.id = selected.id
      if (!sameAddress) device.manualAddress = true
    }
    if (previous?.passwordSaved && !saved) {
      if (!confirmed) return { action: 'confirm', name: previous.name, savePassword }
      device.confirmPasswordReset = true
    }
    if (savePassword) device.savePassword = true
    return { action: 'saveDevice', device }
  }
  if (selected.id && (sameAddress || (!useBackup && saved))) device.id = selected.id
  device.useBackup = useBackup
  device.savePassword = savePassword
  device.useSavedPassword = passwordStorage && !typed && !useBackup && !!saved
  return { action: 'connect', device }
}
