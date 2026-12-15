import type { DeviceRequest, Endpoint } from '../../../../../contracts/device.ts'
import type { Settings } from '../../../../../contracts/settings.ts'
import { type AddressFields, endpoint, routeSettings } from './deviceValidation.ts'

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
