// @ts-check
const { createMonitor } = require('../connection/tcp-health.cjs')
const { deviceOptions, profile, trimHistory, remember, resolveDevice, targetKey, markConnected } = require('../storage/profiles.cjs')

function createSessionManager({ home, store, vault, windows, notify, connection, operations, publishDevices }) {
  const { signal } = operations
  const sessions = new Map()
  const stopping = new Map()
  let shutdownTask

  function current(c) {
    return !signal.aborted && sessions.get(c.id) === c
  }
  function busy(id) {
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
  function switchTo(id) {
    if (id === null) return windows.focus(home)
    const current = id ? sessions.get(id) : sessions.values().next().value
    windows.focus(current?.win || home)
  }

  async function trimAfterClose(id) {
    const { recent } = store.value
    if (!recent.some(r => r.id === id) || trimHistory(recent, sessions).some(r => r.id === id)) return
    try {
      await store.change(state => ({ recent: trimHistory(state.recent, sessions) }))
      await vault.prune(store.value.recent)
      publishDevices()
    } catch {
      notify('notice', '未能清理最近使用的设备记录。')
    }
  }

  // Closing a window and losing a gateway are independent events. Retire
  // immediately in either case, even if the user keeps a draft window open.
  function release(c) {
    if (c.cleanup) return c.cleanup
    c.pendingSave = null
    if (sessions.get(c.id) === c) sessions.delete(c.id)
    const stopped = Promise.resolve().then(() => c.engine.stop()).then(() => true, () => {
      notify('notice', '内置会话未能正常关闭。')
      return false
    })
    // A successful connection can still be writing its profile or password.
    // Drain only this owner's writes before a replacement reads the profile.
    const saved = Promise.all(c.writes).then(() => trimAfterClose(c.id))
    c.cleanup = Promise.all([stopped, saved])
      .then(([ok]) => ok)
      .finally(() => stopping.delete(c.id))
    stopping.set(c.id, c)
    c.fileSession?.retire()
    c.monitor?.close()
    windows.retire(c)
    update()
    return c.cleanup
  }

  function closed(c) {
    if (c.cleanup) {
      if (!signal.aborted && !occupied() && !windows.hasViewers()) windows.focus(home)
      return
    }
    void release(c)
    if (!signal.aborted && (!occupied() || home.isVisible())) windows.focus(home)
  }

  async function connect(input, record, target) {
    const { device, backup, initial, engine, pendingSave } = await connection.prepare(input, record, signal)
    const { name, host, port, mode } = device
    const { id } = record
    const options = deviceOptions(record.options, store.value.preferences)
    const c = { id, target, engine, pendingSave, options, input: record.input, active: { id, name, host, mode, status: 'connecting' },
      backup: !!backup, writes: new Set() }
    try {
      signal.throwIfAborted()
      c.fileSession = connection.openFiles(record, device, backup)
      c.monitor = createMonitor({ address:{host, port}, backup:c.backup, initial, auto:store.value.preferences.autoPing,
        publish(ping) {
          if (!current(c)) return
          windows.send(c, 'ping', ping)
          publishDevices()
        }
      })
      const entry = await windows.open(c, closed)
      const { win } = entry
      c.win = win
      signal.throwIfAborted()
      if (c.cleanup || win.isDestroyed()) throw Error('远程窗口已关闭。')
      sessions.set(id, c)
      engine.closed.then(() => {
        if (!current(c)) return
        // A veto keeps local work visible without retaining ownership.
        if (!win.isDestroyed()) win.close()
        if (!c.cleanup) closed(c)
        notify('notice', '内置会话已结束。')
      })
      // A different entry point did not load this row into its editor.
      // Update usage without overwriting the saved alias, backup or preferences.
      const viaAlias = input.id !== id
      await store.change(state => {
        const previous = viaAlias && state.recent.find(item => item.id === id)
        const next = previous || { ...record, options: input.options }
        return { recent: remember(state.recent, next, Date.now(), sessions) }
      })
      await vault.prune(store.value.recent)
      const saved = store.value.recent.find(r => r.id === id)
      c.input = saved?.input
      Object.assign(options, deviceOptions(viaAlias ? record.options : saved?.options, store.value.preferences))
      if (!current(c) || win.isDestroyed()) throw Error('远程窗口已关闭。')
      await windows.show(entry, signal)
      if (!current(c) || win.isDestroyed()) throw Error('远程窗口已关闭。')
      update()
    } catch (err) {
      if (!c.cleanup && c.win && !c.win.isDestroyed()) c.win.destroy()
      await release(c)
      throw err
    }
  }

  async function setOptions(c, patch, input) {
    if (!current(c)) throw Error('远程窗口已关闭。')
    /** @type {ReturnType<typeof profile>} */
    let next
    await store.change(state => {
      const recent = state.recent.map(r => {
        if (r.id !== c.id) return r
        next = profile({ ...r, input: input ?? r.input, options: { ...r.options, ...patch } })
        return next
      })
      if (!next) throw Error('设备记录已移除，无法保存偏好。')
      return { recent }
    })
    publishDevices()
    if (!current(c)) return
    c.options = deviceOptions(next.options, store.value.preferences)
    c.input = next.input
    windows.send(c, 'preferences', c.options, input ? c.input : undefined)
  }

  /** @param {import('../../../../contracts/session.ts').SessionStatus} data */
  function status(data, { c, secondary }) {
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

  async function recordConnection(c, pendingSave) {
    try {
      await store.change(state => ({ recent: markConnected(state.recent, c.id) }))
      if (pendingSave) {
        const record = store.value.recent.find(r => r.id === c.id)
        const written = await vault.commit(pendingSave, record)
        if (written && current(c)) windows.sendPrimary(c, 'notice', '密码已在本机加密保存')
      }
    } catch {
      const message = pendingSave ? '已连接，但未能保存新密码，请检查存储权限。' : '无法更新连接记录。'
      notify('notice', message)
      if (current(c)) windows.sendPrimary(c, 'notice', message)
    }
    if (current(c)) update()
    else if (!signal.aborted) publishDevices()
  }

  // Reserve both keys before waiting. A legacy duplicate may be stopping
  // under a different ID. Deletions only affect the selected record.
  function withInactiveDevice(id, action, work, target = undefined) {
    return operations.exclusive(id, action, async () => {
      if (sessions.has(id)) throw Error('请先关闭该设备的远程窗口。')
      const previous = [...stopping.values()].filter(c => c.id === id || c.target === target)
      if (previous.length && (await Promise.all(previous.map(c => c.cleanup))).includes(false)) {
        throw Error('内置会话未能正常关闭。')
      }
      return work()
    }, target)
  }

  async function deviceAction(input, saveOffline) {
    try {
      signal.throwIfAborted()
      const record = resolveDevice(store.value.recent, input, !!saveOffline)
      const { id } = record
      const target = targetKey(record)
      const owner = sessions.get(id) ?? [...sessions.values()].find(c => c.target === target)
      if (owner) {
        if (saveOffline) throw Error('该设备正在使用，请先关闭远程窗口。')
        return switchTo(owner.id)
      }
      return await withInactiveDevice(id, saveOffline ? 'save' : 'connect', () => {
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
    active: id => sessions.has(id),
    ping: id => sessions.get(id)?.monitor.snapshot(),
    checkPing: id => sessions.get(id)?.monitor.check(),
    setOptions: (c, patch, input) => operations.run(() => setOptions(c, patch, input), c.writes),
    shutdown: () => shutdownTask ??= drain()
  }
}

module.exports = { createSessionManager }
