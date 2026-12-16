import type { Endpoint } from '../../../../contracts/device.ts'
import { operationError } from '../../../shared/failure.cjs'

type Input = Record<string, unknown>
export type Destination = Endpoint & { name: string }
export type EngineTarget = Destination & { password: string; virtualDisplay?: boolean }

const kinds = new Set<unknown>(['ard', 'ard-high-performance', 'vnc', 'rdp'])
export function isMode(mode: unknown): mode is Endpoint['mode'] {
  return kinds.has(mode)
}

export function endpoint(input: Input): Destination {
  const { mode } = input
  const host = String(input.host || '').trim().replace(/^\[(.*)\]$/, '$1')
  const port = Number(input.port)
  if (!isMode(mode) || !host || host.length > 253 || /[\s/\\?#@\x00-\x1f]/.test(host)) {
    throw operationError('INVALID_REQUEST', '请输入主机名或 IP 地址。')
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw operationError('INVALID_REQUEST', '请输入有效端口。')
  const username = String(input.username || '').trim()
  if (mode !== 'vnc' && !username) throw operationError('INVALID_REQUEST', '请输入远端账户名。')
  const name = String(input.name || host).trim().slice(0, 200) || host
  return { name, host, port, username: mode === 'vnc' ? '' : username, mode }
}

export function target(input: Input): EngineTarget {
  const device = endpoint(input)
  const { password } = input
  if (typeof password !== 'string' || /[\r\n\x00]/.test(password) || (!password && device.mode !== 'vnc')) {
    throw operationError('INVALID_REQUEST', '请检查远端密码。')
  }
  const virtualDisplay = device.mode === 'ard' && input.virtualDisplay === true
  return { ...device, password, ...(virtualDisplay ? { virtualDisplay } : {}) }
}
