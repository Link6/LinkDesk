import type { Device, DeviceRequest, Endpoint } from '../../../../../contracts/device.ts'
import type { Settings } from '../../../../../contracts/settings.ts'
import { sameHost } from '../../services/address.js'
import { type AddressFields, endpoint, matches, routeSettings } from './deviceValidation.ts'

export function capabilities(mode: Endpoint['mode'], macHost: boolean) {
  return { noAudio: !['ard-high-performance', 'rdp'].includes(mode), noKeys: macHost || !mode.startsWith('ard') }
}

export function selectedOptions(mode: Endpoint['mode'], macHost: boolean, options: Settings, defaults: Settings) {
  const { noAudio, noKeys } = capabilities(mode, macHost)
  const patch: Partial<Settings> = {}
  if (options.scene !== 'default') patch.scene = options.scene
  function copy<K extends keyof Settings>(key: K) {
    if (options[key] !== defaults[key]) patch[key] = options[key]
  }
  for (const key of ['glass','zoom','quality','clipboard','autoStart','fullscreen','mini'] as const) copy(key)
  if (!noKeys) copy('keyMode')
  if (!noAudio) copy('audio')
  return patch
}

type Fields = AddressFields & {
  alias: string; wakeMac: string; backup: string; useBackup: boolean; autoBackup: boolean
}
export function deviceDraft(fields: Fields, macHost: boolean, options: Settings, defaults: Settings): DeviceRequest {
  const target = endpoint(fields)
  return {
    ...target,
    name: fields.alias.trim() || target.host,
    ...routeSettings(fields.wakeMac, fields.backup, fields.useBackup, fields.autoBackup, target.port),
    options: selectedOptions(target.mode, macHost, options, defaults)
  }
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
