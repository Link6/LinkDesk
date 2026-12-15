// @ts-check
const { createMonitor } = require('../connection/tcp-health.cjs')
const { scope } = require('../storage/vault.cjs')
const { saveProfile, presets, editHistory, preferences } = require('../storage/profiles.cjs')
const { productName, version } = require('../../../package.json')

function createDeviceService({ store, vault, notify, sessions, windows }) {
  let nearby = { devices: [], problem: '' }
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
  async function testPing(id) {
    const active = sessions.get(id)
    if (active) return { ping: await active.monitor.check() }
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

  function snapshot() {
    const list = sessions.tabs().map(item => ({ ...item, ping: sessions.get(item.id).monitor.snapshot() }))
    const recent = store.value.recent.map(({transfer, ...record}) => {
      const monitor = sessions.get(record.id)?.monitor || savedChecks.get(record.id)
      return { ...record, passwordSaved:vault.has(record), ping:monitor?.snapshot() }
    })
    return { ...nearby, recent, passwordStorage:vault.available, preferences: store.value.preferences,
      scenes: presets(store.value.preferences), productName, version, active: list[0] ?? null, sessions: list }
  }
  function update() {
    for (const [id, monitor] of savedChecks) {
      const record = store.value.recent.find(item => item.id === id)
      if (!record || !monitor.matches(record) || !currentSavedAddress(record)) clearCheck(id)
    }
    notify('devices', snapshot())
    windows.broadcast(sessions.tabs())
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
    if (action === 'forget') {
      if (sessions.busy(id)) throw Error('请先关闭该设备的远程窗口。')
      if (store.value.recent.some(item => item.id === id)) await vault.forget(id)
    }
    await store.change(state => ({ recent: editHistory(state.recent, id, action) }))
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

  return { saveOffline, snapshot, update, testPing, clearCheck, edit, settings, close, discovered }
}

module.exports = { createDeviceService }
