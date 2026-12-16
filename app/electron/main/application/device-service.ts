import type { DeviceRequest } from '../../../../contracts/device.ts'
import type { Output, Snapshot } from '../../../../contracts/ipc.ts'
import type { Preferences } from '../../../../contracts/settings.ts'
import type { DeviceOperations } from './device-operations.ts'
import type { SessionManager } from './session-manager.ts'
import type { Profile, Store, Vault } from './storage.ts'
import { operationError } from '../../../shared/failure.cjs'
import { createMonitor } from '../connection/tcp-health.cjs'
import { scope } from '../storage/vault.cjs'
import { saveProfile, presets, editHistory, preferences } from '../storage/profiles.cjs'
import manifest from '../../../package.json' with { type: 'json' }

const { productName, version } = manifest
type Discovery = Pick<Snapshot, 'devices' | 'problem'>
type Dependencies = {
  store: Store
  vault: Vault
  notify(channel: 'devices', state: Snapshot): void
  sessions: SessionManager
  operations: DeviceOperations
}
export type DeviceService = ReturnType<typeof createDeviceService>

export function createDeviceService({ store, vault, notify, sessions, operations }: Dependencies) {
  let nearby: Discovery = { devices: [], problem: '' }
  const savedChecks = new Map<string, ReturnType<typeof createMonitor>>()

  // An inactive device is tested only on request. Use the saved endpoint,
  // never a host/port supplied by a diagnostics renderer.
  function currentSavedAddress(record: Profile) {
    if (record.manualAddress || vault.has(record)) return true
    const found = nearby.devices.find(item => item.id === record.id)
    return !found || (found.port === record.port && found.host.toLowerCase() === record.host.toLowerCase())
  }
  function clearCheck(id: string) {
    savedChecks.get(id)?.close()
    savedChecks.delete(id)
  }
  async function testPing(id: string): Promise<Output<'testPing'>> {
    operations.signal.throwIfAborted()
    const active = sessions.checkPing(id)
    if (active) return { ping: await active }
    const record = store.value.recent.find(item => item.id === id)
    if (!record) throw operationError('INVALID_REQUEST', '请先保存设备，再测量延迟。')
    if (sessions.busy(id)) throw operationError('OPERATION_FAILED', '正在处理该设备，请稍后再试。')
    if (!currentSavedAddress(record)) throw operationError('INVALID_REQUEST', '附近设备的地址已变化，请先核对并保存地址。')
    let monitor = savedChecks.get(id)
    if (!monitor?.matches(record)) {
      clearCheck(id)
      monitor = createMonitor({ address: record, auto:false, publish: () => notify('devices', snapshot()) })
      savedChecks.set(id, monitor)
    }
    return { ping: await monitor.check() }
  }

  function snapshot(): Snapshot {
    const list = sessions.homeTabs()
    const readings = new Map(list.map(item => [item.id, item.ping]))
    const recent = store.value.recent.map(({transfer, input, ...record}) => {
      const ping = readings.get(record.id) ?? savedChecks.get(record.id)?.snapshot()
      return { ...record, passwordSaved:vault.has(record), ping }
    })
    const scenes = presets(store.value.preferences)
    return { ...nearby, recent, passwordStorage:vault.available, preferences: store.value.preferences,
      scenes, productName, version, active: list[0] ?? null, sessions: list }
  }
  function update() {
    for (const [id, monitor] of savedChecks) {
      const record = store.value.recent.find(item => item.id === id)
      if (!record || sessions.active(id) || !monitor.matches(record) || !currentSavedAddress(record)) clearCheck(id)
    }
    notify('devices', snapshot())
  }
  // Saving a profile never resolves an address, calls the gateway, or reads an
  // existing password. Only an explicit opt-in can write a new encrypted value.
  async function saveOffline(input: DeviceRequest, record: Profile): Promise<Output<'saveDevice'>> {
    if (input.autoBackup && !record.backupHost) throw operationError('INVALID_REQUEST', '请填写备用地址。')
    const previous = store.value.recent.find(item => item.id === record.id)
    const reset = previous && scope(previous) !== scope(record) && vault.has(previous)
    if (reset && input.confirmPasswordReset !== true) {
      throw operationError('INVALID_REQUEST', '设备地址、账号或模式已变更，请确认是否清除原密码。')
    }
    const savePassword = input.savePassword === true
    if (savePassword && input.useBackup) throw operationError('INVALID_REQUEST', '备用地址不能保存为主地址的密码。')
    const secret = savePassword ? await vault.seal(record, input.password, vault.begin(record)) : null
    input.password = ''
    await store.change(state => ({
      recent: saveProfile(state.recent, { ...record, options: input.options })
    }))
    // The profile is already durable. If the second write fails, tell the
    // user exactly which part succeeded instead of suggesting a second insert.
    let message: string | undefined
    try {
      if (reset) await vault.prune(store.value.recent)
      if (secret && !await vault.commit(secret, record)) {
        message = '设备已保存，密码保存已取消。未发起连接。'
      }
    } catch {
      message = reset
        ? '设备已保存，密码更新未完成。请在连接设置中检查已保存的密码。'
        : '设备已保存，但新密码未写入。请检查存储权限后重新编辑。'
    }
    update()
    return { id: record.id, passwordSaved: vault.has(record), message }
  }

  async function edit(id: string, action: 'favorite' | 'forget') {
    const apply = async () => {
      await store.change(state => ({ recent: editHistory(state.recent, id, action) }))
      update()
    }
    if (action !== 'forget') return operations.run(apply)
    return sessions.withInactiveDevice(id, action, async () => {
      const record = store.value.recent.find(item => item.id === id)
      if (!record) throw operationError('INVALID_REQUEST', '找不到这条连接记录。')
      const saved = vault.has(record)
      await vault.forget(id)
      try { await apply() }
      catch (error) {
        if (!saved) throw error
        update()
        throw operationError('STORAGE_ERROR', '已清除密码，但设备记录未能删除。请检查存储权限后重试。')
      }
    })
  }

  async function forgetPassword(id: string) {
    if (!store.value.recent.some(item => item.id === id)) throw operationError('INVALID_REQUEST', '找不到设备。')
    await vault.forget(id)
    update()
  }

  async function clearPasswords() {
    await vault.clear()
    update()
  }

  async function settings(patch: Partial<Preferences>) {
    await store.change(state => ({ preferences: preferences(patch, state.preferences) }))
    sessions.refreshMonitors()
    update()
  }

  function close() {
    for (const id of savedChecks.keys()) clearCheck(id)
  }

  function discovered(state: Discovery) {
    nearby = state
    update()
  }

  return {
    saveOffline, snapshot, update, testPing, edit, close, discovered,
    settings: (patch: Partial<Preferences>) => operations.run(() => settings(patch)),
    forgetPassword: (id: string) => operations.run(() => forgetPassword(id)),
    clearPasswords: () => operations.run(clearPasswords)
  }
}
