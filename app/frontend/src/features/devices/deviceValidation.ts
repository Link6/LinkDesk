import type { Endpoint } from '../../../../../contracts/device.ts'
import { parseAddress, sameHost } from '../../services/address.js'

export type AddressFields = Omit<Endpoint, 'port'> & { port: string | number }
export function matches(record: Endpoint, target: AddressFields) {
  return sameHost(record.host, target.host) && record.port === Number(target.port) &&
    record.mode === target.mode && (record.mode === 'vnc' || record.username.trim() === target.username.trim())
}

export function endpoint(fields: AddressFields): Endpoint {
  const { host, port: inline } = parseAddress(fields.host.trim())
  if (!host || inline !== undefined) throw Error('请填写主机名或 IP 地址，并在右侧单独填写端口。')
  const port = Number(fields.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('端口范围为 1 至 65535。')
  const username = fields.mode === 'vnc' ? '' : fields.username.trim()
  if (fields.mode !== 'vnc' && !username) throw Error('请输入远端账户名。')
  return { host, port, mode: fields.mode, username }
}

export class NetworkError extends Error {
  field: 'backup' | 'wakeMac'
  constructor(field: 'backup' | 'wakeMac', message: string) {
    super(message)
    this.field = field
  }
}

export function routeSettings(wake: string, backup: string, useBackup: boolean, autoBackup: boolean, port: number) {
  const wakeMac = wake.trim()
  if (wakeMac && !/^(?!0{12}$|f{12}$)[\da-f]{12}$/i.test(wakeMac.replace(/[:-]/g, ''))) {
    throw new NetworkError('wakeMac', '请检查设备的网卡 MAC 地址。')
  }
  try {
    const value = backup.trim()
    if ((useBackup || autoBackup) && !value) throw Error('请填写备用地址。')
    const { host: backupHost, port: backupPort = port } = parseAddress(value)
    return { wakeMac, autoBackup, backupHost, backupPort }
  } catch (error) {
    throw new NetworkError('backup', (error as Error).message)
  }
}
