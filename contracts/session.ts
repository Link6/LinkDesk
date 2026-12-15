import type { Device } from './device.ts'
import type { Phase } from './viewer.ts'

export type SessionStatus = { status: Phase; detail?: string | null }
export type Session = Pick<Device, 'id' | 'name' | 'host' | 'mode'> & SessionStatus
