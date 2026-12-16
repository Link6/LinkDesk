import type { HomeEvents, ViewerEvents } from '../../../../contracts/channels.ts'
import type { DeviceRequest } from '../../../../contracts/device.ts'
import type { Output } from '../../../../contracts/ipc.ts'
import type { Session, SessionStatus } from '../../../../contracts/session.ts'
import type { Settings } from '../../../../contracts/settings.ts'
import type { ConnectionService } from './connection-service.ts'
import type { Action, DeviceOperations } from './device-operations.ts'
import type { InputSettings, PendingSave, Profile, Store, Vault } from './storage.ts'
import type { WindowEntry } from '../windows/types.ts'
import { deviceOptions, mergeOptions, unchangedOptions } from '../../../shared/device-options.cjs'
import { operationError } from '../../../shared/failure.cjs'
import { createMonitor } from '../connection/tcp-health.cjs'
import { profile, trimHistory, remember, resolveDevice, targetKey, markConnected } from '../storage/profiles.cjs'

// The owner survives partial startup and a declined window close. Only a
// session with all three resources can enter the live map.
export type Owner = {
  id: string
  target: string
  engine: Awaited<ReturnType<ConnectionService['prepare']>>['engine']
  pendingSave: PendingSave | null
  options: Settings
  virtualDisplay: boolean
  temporaryOptions?: Partial<Settings>
  input?: InputSettings
  active: Session
  backup: boolean
  writes: Set<Promise<void>>
  recorded?: boolean
  cleanup?: Promise<boolean>
  fileSession?: ReturnType<ConnectionService['openFiles']>
  monitor?: ReturnType<typeof createMonitor>
  win?: Electron.BrowserWindow
}
export type Prepared = Owner & Required<Pick<Owner, 'fileSession' | 'monitor'>>
export type LiveSession = Prepared & { win: Electron.BrowserWindow }
type Windows = {
  open(c: Prepared, closed: (owner: Owner) => void): Promise<WindowEntry>
  show(entry: WindowEntry, signal: AbortSignal): Promise<void>
  retire(c: Owner): void
  focus(win: Electron.BrowserWindow): void
  broadcast(tabs: Session[]): void
  send<K extends keyof ViewerEvents>(c: Owner, channel: K, ...args: ViewerEvents[K]): void
  sendPrimary(c: Owner, channel: 'notice', message: string): void
  closeSecondary(c: LiveSession): void
  hasViewers(): boolean
  stopTransfers(): Promise<void>
}
type Dependencies = {
  report?: import('../diagnostics.ts').Diagnostics['report']
  home: Electron.BrowserWindow
  store: Store
  vault: Vault
  windows: Windows
  notify: (channel: 'notice', message: HomeEvents['notice']) => void
  connection: ConnectionService
  operations: DeviceOperations
  publishDevices(): void
}
type SaveDevice = (input: DeviceRequest, record: Profile) => Promise<Output<'saveDevice'>>
export type SessionManager = ReturnType<typeof createSessionManager>

export function createSessionManager({ home, store, vault, windows, notify, connection, operations, report, publishDevices }: Dependencies) {
  const { signal } = operations
  const sessions = new Map<string, LiveSession>()
  const stopping = new Map<string, { id: string, target: string, cleanup: Promise<boolean> }>()
  let shutdownTask: Promise<void> | undefined

  function sessionClosed() {
    return operationError(signal.aborted ? 'CANCELLED' : 'SESSION_CLOSED', '远程窗口已关闭。')
  }

  function current(c: Owner): c is LiveSession {
    return !signal.aborted && sessions.get(c.id) === c
  }
  function busy(id: string) {
    return sessions.has(id) || operations.busy(id) || stopping.has(id)
  }
  function occupied() {
    return sessions.size > 0 || operations.opening()
  }
  function refreshMonitors() {
    for (const c of sessions.values()) c.monitor.configure(c.active.status === 'connected', store.value.preferences.autoPing)
  }
  function tabs() { return Array.from(sessions.values(), c => ({ ...c.active })) }
  function update() {
    publishDevices()
    windows.broadcast(tabs())
  }
  function switchTo(id: string | null) {
    if (id === null) return windows.focus(home)
    const current = id ? sessions.get(id) : sessions.values().next().value
    windows.focus(current?.win || home)
  }

  async function trimAfterClose(id: string) {
    const { recent } = store.value
    if (!recent.some(r => r.id === id)) return
    const retained: Profile[] = trimHistory(recent, sessions)
    if (retained.some(r => r.id === id)) return
    try {
      await store.change(state => ({ recent: trimHistory(state.recent, sessions) }))
      await vault.prune(store.value.recent)
      publishDevices()
    } catch {
      report?.('session', 'STORAGE_ERROR')
      notify('notice', '未能清理最近使用的设备记录。')
    }
  }

  // Closing a window and losing a gateway are independent events. Retire
  // immediately in either case, even if the user keeps a draft window open.
  function release(c: Owner) {
    if (c.cleanup) return c.cleanup
    c.pendingSave = null
    if (sessions.get(c.id) === c) sessions.delete(c.id)
    const stopped = Promise.resolve().then(() => c.engine.stop()).then(() => true, () => {
      report?.('session', 'ENGINE_EXITED')
      notify('notice', '内置会话未能正常关闭。')
      return false
    })
    // A successful connection can still be writing its profile or password.
    // Drain only this owner's writes before a replacement reads the profile.
    const saved = Promise.all(c.writes).then(() => trimAfterClose(c.id))
    c.cleanup = Promise.all([stopped, saved])
      .then(([ok]) => ok)
      .finally(() => stopping.delete(c.id))
    stopping.set(c.id, { id: c.id, target: c.target, cleanup: c.cleanup })
    c.fileSession?.retire()
    c.monitor?.close()
    windows.retire(c)
    update()
    return c.cleanup
  }

  function closed(c: Owner) {
    if (c.cleanup) {
      if (!signal.aborted && !occupied() && !windows.hasViewers()) windows.focus(home)
      return
    }
    void release(c)
    if (!signal.aborted && (!occupied() || home.isVisible())) windows.focus(home)
  }

  async function connect(input: DeviceRequest, record: Profile, target: string) {
    const { id } = record
    const previous = store.value.recent.find(item => item.id === id)
    // The editor sends a complete set of overrides ({} means reset). A
    // different entry point never loaded those controls, so its changes
    // apply only to this session. A new manual device has no prior row.
    const alias = input.id !== id ? previous : undefined
    const temporaryOptions = alias ? mergeOptions(input.aliasDefaults, record.options) : undefined
    const base = alias || input.options === undefined ? previous?.options : record.options
    const options = deviceOptions(base, store.value.preferences, temporaryOptions)
    const virtualDisplay = record.mode === 'ard' && options.virtualDisplay !== false
    const { device, backup, initial, engine, pendingSave } = await connection.prepare(input, record, signal, virtualDisplay)
    const { name, host, port, mode } = device
    const c: Owner = { id, target, engine, pendingSave, options, virtualDisplay, temporaryOptions, input: record.input, active: { id, name, host, mode, status: 'connecting' },
      backup: !!backup, writes: new Set() }
    try {
      signal.throwIfAborted()
      const files = Object.assign(c, { fileSession: connection.openFiles(record, device, backup) })
      const monitor = createMonitor({ address:{host, port}, backup:c.backup, initial, auto:store.value.preferences.autoPing,
        publish(ping) {
          if (!current(c)) return
          windows.send(c, 'ping', ping)
          publishDevices()
        }
      })
      const prepared = Object.assign(files, { monitor })
      const entry = await windows.open(prepared, closed)
      const { win } = entry
      const live = Object.assign(prepared, { win })
      signal.throwIfAborted()
      if (c.cleanup || win.isDestroyed()) throw sessionClosed()
      sessions.set(id, live)
      engine.closed.then(() => {
        if (!current(c)) return
        // A veto keeps local work visible without retaining ownership.
        if (!win.isDestroyed()) win.close()
        if (!c.cleanup) closed(c)
        notify('notice', '内置会话已结束。')
      })
      await store.change(state => {
        const next = alias
          ? state.recent.find(item => item.id === id) ?? alias
          : { ...record, options: input.options }
        return { recent: remember(state.recent, next, Date.now(), sessions) }
      })
      await vault.prune(store.value.recent)
      const saved = store.value.recent.find(r => r.id === id)
      c.input = saved?.input
      c.options = deviceOptions(saved?.options, store.value.preferences, temporaryOptions)
      if (!current(c) || win.isDestroyed()) throw sessionClosed()
      await windows.show(entry, signal)
      if (!current(c) || win.isDestroyed()) throw sessionClosed()
      update()
    } catch (err) {
      if (!c.cleanup && c.win && !c.win.isDestroyed()) c.win.destroy()
      await release(c)
      throw err
    }
  }

  async function setOptions(c: Prepared, patch: Partial<Settings>, input?: InputSettings) {
    if (!current(c)) throw sessionClosed()
    let next: Profile | undefined
    await store.change(state => {
      const recent = state.recent.map(r => {
        if (r.id !== c.id) return r
        next = profile({ ...r, input: input ?? r.input, options: mergeOptions(r.options, patch) })
        return next
      })
      if (!next) throw operationError('INVALID_REQUEST', '设备记录已移除，无法保存偏好。')
      return { recent }
    })
    publishDevices()
    if (!current(c) || !next) return
    // An explicit viewer edit supersedes just those temporary controls, and
    // only after the profile write succeeds.
    if (c.temporaryOptions) c.temporaryOptions = unchangedOptions(c.temporaryOptions, patch)
    c.options = deviceOptions(next.options, store.value.preferences, c.temporaryOptions)
    c.input = next.input
    windows.send(c, 'preferences', c.options, input ? c.input : undefined)
  }

  function status(data: SessionStatus, { c, secondary }: Pick<WindowEntry, 'c' | 'secondary'>) {
    if (!current(c) || secondary) return
    if (!['connected','connecting','waiting','reconnecting','failed','disconnected'].includes(data?.status)) return
    const detail = String(data.detail || '').slice(0, 240)
    if (data.status === c.active.status && detail === c.active.detail) return
    Object.assign(c.active, { status: data.status, detail })
    c.monitor.configure(data.status === 'connected', store.value.preferences.autoPing)
    if (data.status === 'connected' && !c.recorded) {
      c.recorded = true
      const pendingSave = c.pendingSave
      c.pendingSave = null
      return operations.run(() => recordConnection(c, pendingSave), c.writes)
    }
    // Loss of the transport or display size is transient. Only a return
    // to the picker or a terminal phase ends the current remote desktop.
    if (['waiting', 'failed', 'disconnected'].includes(data.status)) {
      c.recorded = false
      windows.closeSecondary(c)
    }
    update()
  }

  async function recordConnection(c: LiveSession, pendingSave: PendingSave | null) {
    try {
      await store.change(state => ({ recent: markConnected(state.recent, c.id) }))
      if (pendingSave) {
        const record = store.value.recent.find(r => r.id === c.id)
        const written = await vault.commit(pendingSave, record)
        if (written && current(c)) windows.sendPrimary(c, 'notice', '密码已在本机加密保存')
      }
    } catch {
      report?.('session', 'STORAGE_ERROR')
      const message = pendingSave ? '已连接，但未能保存新密码，请检查存储权限。' : '无法更新连接记录。'
      notify('notice', message)
      if (current(c)) windows.sendPrimary(c, 'notice', message)
    }
    if (current(c)) update()
    else if (!signal.aborted) publishDevices()
  }

  // Reserve both keys before waiting. A legacy duplicate may be stopping
  // under a different ID. Deletions only affect the selected record.
  function withInactiveDevice<T>(id: string, action: Action, work: () => Promise<T>, target?: string) {
    return operations.exclusive(id, action, async () => {
      if (sessions.has(id)) throw operationError('OPERATION_FAILED', '请先关闭该设备的远程窗口。')
      const previous = [...stopping.values()].filter(c => c.id === id || c.target === target)
      if (previous.length && (await Promise.all(previous.map(c => c.cleanup))).includes(false)) {
        throw operationError('ENGINE_EXITED', '内置会话未能正常关闭。')
      }
      return work()
    }, target)
  }

  function deviceAction(input: DeviceRequest): Promise<void>
  function deviceAction(input: DeviceRequest, saveOffline: SaveDevice): Promise<Output<'saveDevice'>>
  async function deviceAction(input: DeviceRequest, saveOffline?: SaveDevice) {
    try {
      signal.throwIfAborted()
      const record: Profile = resolveDevice(store.value.recent, input, !!saveOffline)
      const { id } = record
      const target = targetKey(record)
      const owner = sessions.get(id) ?? [...sessions.values()].find(c => c.target === target)
      if (owner) {
        if (saveOffline) throw operationError('OPERATION_FAILED', '该设备正在使用，请先关闭远程窗口。')
        return switchTo(owner.id)
      }
      return await withInactiveDevice<void | Output<'saveDevice'>>(id, saveOffline ? 'save' : 'connect', () => {
        signal.throwIfAborted()
        return saveOffline ? saveOffline(input, record) : connect(input, record, target)
      }, target)
    } finally {
      input.password = ''
      if (!signal.aborted && !occupied()) windows.focus(home)
    }
  }

  async function drain() {
    const commands = operations.close()
    const transfers = windows.stopTransfers()
    for (const c of sessions.values()) c.monitor.close()
    await commands
    for (const c of sessions.values()) release(c)
    await Promise.all([transfers, ...Array.from(stopping.values(), c => c.cleanup)])
    await Promise.all([store.flush(), vault.flush()])
  }

  return {
    occupied, busy, tabs, switchTo, withInactiveDevice, deviceAction, status, refreshMonitors,
    active: (id: string) => sessions.has(id),
    homeTabs: () => Array.from(sessions.values(), c => ({ ...c.active, ping: c.monitor.snapshot() })),
    checkPing: (id: string) => sessions.get(id)?.monitor.check(),
    setOptions: (c: Prepared, patch: Partial<Settings>, input?: InputSettings) =>
      operations.run(() => setOptions(c, patch, input), c.writes),
    shutdown: () => shutdownTask ??= drain()
  }
}
