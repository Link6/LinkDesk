import electron from 'electron'
import { operationError } from '../../../shared/failure.cjs'
import type { DeviceRequest } from '../../../../contracts/device.ts'
import type { Profile, Store, TransferSettings, Vault } from './storage.ts'
import { route } from '../connection/network.cjs'
import type { Destination } from '../connection/endpoint.ts'
import { target } from '../connection/endpoint.ts'
import type { PrepareEngine } from '../connection/engine.ts'
import { scope } from '../storage/vault.cjs'
import { transferSettings } from '../storage/profiles.cjs'
import { transferSession } from '../files/transfer.ts'

type Dependencies = {
  home: Electron.BrowserWindow
  store: Store
  vault: Vault
  prepareEngine: PrepareEngine
}
export type ConnectionService = ReturnType<typeof createConnectionService>

export function createConnectionService({ home, store, vault, prepareEngine }: Dependencies) {
  async function prepare(input: DeviceRequest, record: Profile, signal: AbortSignal, virtualDisplay = false) {
    const useSaved = input.useSavedPassword === true
    // Matching another entry by address for history must not authorize a read.
    if (useSaved && (!input.id || input.id !== record.id)) {
      throw operationError('INVALID_REQUEST', '请从已保存的设备记录中使用密码。')
    }
    const save = input.savePassword === true
    if (useSaved && (save || input.password)) throw operationError('INVALID_REQUEST', '请只选择一种密码来源。')
    const ticket = useSaved || save ? vault.begin(record) : null
    const { device, backup, ms } = await route(input, record, { signal })
    signal.throwIfAborted()
    const initial = ms !== undefined && Number.isFinite(ms) ? { ms, at:Date.now() } : undefined
    if (backup && (save || useSaved)) {
      throw operationError('INVALID_REQUEST', '备用地址不能使用或保存主地址的密码，请核对地址后手动输入并取消保存。')
    }
    if (backup && input.password && !input.useBackup) {
      const answer = await electron.dialog.showMessageBox(home, {
        type:'question', signal, message:'主地址不可达，确认使用备用地址？',
        detail:'仅在确定这是同一台设备时继续。将使用本次输入的密码连接 ' + device.host + '（端口 ' + device.port + '）。',
        buttons:['取消','使用备用地址'], defaultId:0, cancelId:0, noLink:true
      })
      signal.throwIfAborted()
      if (answer.response !== 1) throw operationError('CANCELLED', '已取消使用备用地址。')
    }
    const start = await prepareEngine(signal)
    signal.throwIfAborted()
    let password = input.password
    input.password = ''
    let rotate = false
    if (useSaved) {
      const saved = store.value.recent.find(item => item.id === record.id)
      if (!ticket || !saved || scope(saved) !== scope(record) || scope({...device, id:record.id}) !== scope(saved)) {
        throw operationError('INVALID_REQUEST', '地址或账户已变更，请重新输入密码。')
      }
      const result = await vault.read(saved, ticket)
      password = result.password
      rotate = result.rotate
    }
    const auth = target({ ...device, password, virtualDisplay })
    try {
      const pendingSave = ticket && (save || rotate) ? await vault.seal(record, password, ticket) : null
      password = ''
      signal.throwIfAborted()
      const engine = await start(auth)
      return { device, backup, initial, engine, pendingSave }
    } finally {
      auth.password = ''
    }
  }

  function openFiles(record: Profile, device: Destination, backup?: boolean) {
    const { id } = record
    const prior = store.value.recent.find(item => item.id === id)
    const destination = !backup && prior && scope(prior) === scope(record) ? prior.transfer : undefined
    return transferSession(device, destination, async (next: unknown) => {
      if (backup) return
      const transfer: TransferSettings | undefined = transferSettings(next)
      if (!transfer) throw operationError('INVALID_REQUEST', '无效的传输设置。')
      await store.change(state => ({
        recent: state.recent.map(item => item.id === id && scope(item) === scope(record)
          ? { ...item, transfer } : item)
      }))
    })
  }

  return { prepare, openFiles }
}
