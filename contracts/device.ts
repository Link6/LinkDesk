import type { Settings } from './settings.ts'

export type Endpoint = {
  mode: 'ard' | 'ard-high-performance' | 'vnc' | 'rdp'
  host: string
  port: number
  username: string
}
export type Device = Endpoint & {
  id: string
  name: string
  backupHost?: string
  backupPort?: number
  autoBackup?: boolean
  manualAddress?: boolean
  wakeMac?: string
  options?: Partial<Settings>
  favorite?: boolean
  lastSaved?: number
  lastConnected?: number
  lastUsed?: number
  passwordSaved?: boolean
}
export type DeviceRequest = Omit<Device, 'id' | 'passwordSaved'> & {
  id?: string
  /** Explicit preset values for this connection only, if another saved profile matches. */
  aliasDefaults?: Partial<Settings>
  useBackup?: boolean
  password?: string
  useSavedPassword?: boolean
  savePassword?: boolean
  confirmPasswordReset?: boolean
}
