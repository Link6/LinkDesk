// @ts-check
/** @import { Output, Snapshot } from '../../../../contracts/ipc.ts' */
/** @import { Device } from '../../../../contracts/device.ts' */
/** @import { Session } from '../../../../contracts/session.ts' */
const { createMonitor } = require('../connection/tcp-health.cjs')
const { scope } = require('../storage/vault.cjs')
const { saveProfile, presets, editHistory, preferences } = require('../storage/profiles.cjs')
const { productName, version } = require('../../../package.json')

function createDeviceService({ store, vault, notify, sessions, operations }) {
  /** @type {Pick<Snapshot, 'devices' | 'problem'>} */
  let nearby = { devices: [], problem: '' }
  /** @type {Map<string, ReturnType<typeof createMonitor>>} */
  const savedChecks = new Map()

  // An inactive device is tested only on request. Use the saved endpoint,
  // never a host/port supplied by a diagnostics renderer.
  function currentSavedAddress(record) {
    if (record.manualAddress || vault.has(record)) return true
    const found = nearby.devices.find(item => item.id === record.id)
    return !found || (found.port === record.port && found.host.toLowerCase() === record.host.toLowerCase())
  }
  function clearCheck(id) {
    savedChecks.get(id)?.close()
    savedChecks.delete(id)
  }
  /** @param {string} id @returns {Promise<Output<'testPing'>>} */
  async function testPing(id) {
    operations.signal.throwIfAborted()
    const active = sessions.checkPing(id)
    if (active) return { ping: await active }
    const record = store.value.recent.find(item => item.id === id)
    if (!record) throw Error('请先保存设备，再测量延迟。')
    if (sessions.busy(id)) throw Error('正在处理该设备，请稍后再试。')
    if (!currentSavedAddress(record)) throw Error('附近设备的地址已变化，请先核对并保存地址。')
    let monitor = savedChecks.get(id)
    if (!monitor?.matches(record)) {
      clearCheck(id)
      monitor = createMonitor({ address: record, auto:false, publish: () => notify('devices', snapshot()) })
      savedChecks.set(id, monitor)
    }
    return { ping: await monitor.check() }
  }

  /** @returns {Snapshot} */
  function snapshot() {
    /** @type {Session[]} */
    const tabs = sessions.tabs()
    /** @type {(Device & { transfer?: unknown })[]} */
    const records = store.value.recent
    const list = tabs.map(item => ({ ...item, ping: sessions.ping(item.id) }))
    const recent = records.map(({transfer, ...record}) => {
      const ping = sessions.ping(record.id) ?? savedChecks.get(record.id)?.snapshot()
      return { ...record, passwordSaved:vault.has(record), ping }
    })
    // presets uses Object.fromEntries, which loses the scene names in inference.
    const scenes = /** @type {Snapshot['scenes']} */ (presets(store.value.preferences))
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
  async function saveOffline(input, record) {
    if (input.autoBackup && !record.backupHost) throw Error('请填写备用地址。')
    const previous = store.value.recent.find(item => item.id === record.id)
    const reset = previous && scope(previous) !== scope(record) && vault.has(previous)
    if (reset && input.confirmPasswordReset !== true) {
      throw Error('设备地址、账号或模式已变更，请确认是否清除原密码。')
    }
    const savePassword = input.savePassword === true
    if (savePassword && input.useBackup) throw Error('备用地址不能保存为主地址的密码。')
    const secret = savePassword ? await vault.seal(record, input.password, vault.begin(record)) : null
    input.password = ''
    await store.change(state => ({
      recent: saveProfile(state.recent, { ...record, options: input.options })
    }))
    // The profile is already durable. If the second write fails, tell the
    // user exactly which part succeeded instead of suggesting a second insert.
    let message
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

  async function edit(id, action) {
    const apply = async () => {
      await store.change(state => ({ recent: editHistory(state.recent, id, action) }))
      update()
    }
    if (action !== 'forget') return operations.run(apply)
    return sessions.withInactiveDevice(id, action, async () => {
      const record = store.value.recent.find(item => item.id === id)
      if (!record) throw Error('找不到这条连接记录。')
      const saved = vault.has(record)
      await vault.forget(id)
      try { await apply() }
      catch (error) {
        if (!saved) throw error
        update()
        throw Error('已清除密码，但设备记录未能删除。请检查存储权限后重试。')
      }
    })
  }

  async function forgetPassword(id) {
    if (!store.value.recent.some(item => item.id === id)) throw Error('找不到设备。')
    await vault.forget(id)
    update()
  }

  async function clearPasswords() {
    await vault.clear()
    update()
  }

  async function settings(patch) {
    await store.change(state => ({ preferences: preferences(patch, state.preferences) }))
    sessions.refreshMonitors()
    update()
  }

  function close() {
    for (const id of savedChecks.keys()) clearCheck(id)
  }

  function discovered(state) {
    nearby = state
    update()
  }

  return {
    saveOffline, snapshot, update, testPing, edit, close, discovered,
    settings: patch => operations.run(() => settings(patch)),
    forgetPassword: id => operations.run(() => forgetPassword(id)),
    clearPasswords: () => operations.run(clearPasswords)
  }
}

module.exports = { createDeviceService }
