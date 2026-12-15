// @ts-check
const { createMonitor } = require('../connection/tcp-health.cjs')
const { deviceOptions, profile, trimHistory, remember, resolveDevice, markConnected } = require('../storage/profiles.cjs')

function createSessionManager({ home, store, vault, windows, notify, connection, update, publishDevices, onOpen }) {
  const { focus } = windows
  let quitting = false
  const sessions = new Map()
  const pending = new Map()
  const stopping = new Set()
  const writes = new Set()

  // A status change can enqueue a vault write after its profile update resolves.
  // Wait for the whole operation before flushing the stores on quit.
  function trackWrite(operation) {
    const task = operation.finally(() => writes.delete(task))
    writes.add(task)
    return task
  }

  function busy(id) {
    return sessions.has(id) || pending.has(id)
  }

  function refreshMonitors() {
    for (const c of sessions.values()) c.monitor.configure(c.active.status === 'connected', store.value.preferences.autoPing)
  }

  function tabs() { return Array.from(sessions.values(), c => ({ ...c.active })) }
  function switchTo(id) {
    if (id === null) return focus(home)
    const current = id ? sessions.get(id) : sessions.values().next().value
    focus(current?.win || home)
  }

  async function trimAfterClose(id) {
    const { recent } = store.value
    if (!recent.some(r => r.id === id) || trimHistory(recent, sessions).some(r => r.id === id)) return
    try {
      await store.change(state => ({ recent: trimHistory(state.recent, sessions) }))
      await vault.prune(store.value.recent)
      update()
    } catch {
      notify('notice', '未能清理最近使用的设备记录。')
    }
  }

  // Publish the removal synchronously. Every close path shares one stop promise.
  function release(c) {
    if (c.cleanup) return c.cleanup
    c.pendingSave = null
    if (sessions.get(c.id) === c) sessions.delete(c.id)
    const engineStop = Promise.resolve().then(() => c.engine.stop())
      .catch(() => notify('notice', '内置会话未能正常关闭。'))
    const stop = Promise.all([engineStop, trimAfterClose(c.id)]).finally(() => stopping.delete(stop))
    c.cleanup = stop
    stopping.add(stop)
    c.fileSession?.close()
    c.monitor?.close()
    windows.cancel(c)
    update()
    return stop
  }

  function closed(c) {
    void release(c)
    if (!quitting && (!sessions.size || home.isVisible())) focus(home)
  }

  async function connect(input, record) {
    const { device, backup, initial, engine, pendingSave } = await connection.prepare(input, record)
    const { name, host, port, mode } = device
    const { id } = record
    const options = deviceOptions(record.options, store.value.preferences)
    const c = { id, engine, pendingSave, options, input: record.input, active: { id, name, host, mode, status: 'connecting' },
      backup: !!backup }
    try {
      if (quitting) throw Error('应用正在关闭。')
      c.fileSession = connection.openFiles(record, device, backup)
      c.monitor = createMonitor({ address:{host, port}, backup:c.backup, initial, auto:store.value.preferences.autoPing,
        publish(ping) {
          if (quitting || sessions.get(id) !== c) return
          for (const win of [c.win, c.second]) {
            if (win && !win.isDestroyed()) win.webContents.send('ping', ping)
          }
          publishDevices()
        }
      })
      const entry = await windows.open(c, closed)
      onOpen(id)
      sessions.set(id, c)
      const { win } = entry
      engine.closed.then(() => {
        if (!win.isDestroyed() && !quitting && sessions.get(id) === c) {
          win.close()
          notify('notice', '内置会话已结束。')
        }
      })
      await store.change(state => ({ recent: remember(state.recent, { ...record, options: input.options }, Date.now(), sessions) }))
      await vault.prune(store.value.recent)
      const saved = store.value.recent.find(r => r.id === id)
      c.input = saved?.input
      Object.assign(options, deviceOptions(saved?.options, store.value.preferences))
      if (quitting || win.isDestroyed()) throw Error('远程窗口已关闭。')
      await windows.show(entry)
      update()
    } catch (err) {
      if (c.win && !c.win.isDestroyed()) c.win.destroy()
      await release(c)
      throw err
    }
  }

  async function setOptions(c, patch, input) {
    if (quitting || sessions.get(c.id) !== c) throw Error('远程窗口已关闭。')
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
    c.options = deviceOptions(next.options, store.value.preferences)
    c.input = next.input
    update()
    for (const win of [c.win, c.second]) if (win && !win.isDestroyed()) win.webContents.send('preferences', c.options, input ? c.input : undefined)
  }
  /** @param {import('../../../../contracts/session.ts').SessionStatus} data */
  function status(data, entry) {
    return trackWrite(recordStatus(data, entry))
  }

  async function recordStatus(data, { c, secondary }) {
    if (quitting || sessions.get(c.id) !== c || secondary) return
    if (!['connected','connecting','waiting','reconnecting','failed','disconnected'].includes(data?.status)) return
    const detail = String(data.detail || '').slice(0, 240)
    if (data.status === c.active.status && detail === c.active.detail) return
    Object.assign(c.active, { status: data.status, detail })
    c.monitor.configure(data.status === 'connected', store.value.preferences.autoPing)
    if (data.status === 'connected' && !c.recorded) {
      c.recorded = true
      const pendingSave = c.pendingSave
      c.pendingSave = null
      try {
        await store.change(state => ({ recent: markConnected(state.recent, c.id) }))
        if (pendingSave) {
          const record = store.value.recent.find(r => r.id === c.id)
          const written = await vault.commit(pendingSave, record)
          if (written && !c.win.isDestroyed()) c.win.webContents.send('notice', '密码已在本机加密保存')
        }
      } catch {
        const message = pendingSave ? '已连接，但未能保存新密码，请检查存储权限。' : '无法更新连接记录。'
        notify('notice', message)
        if (!c.win.isDestroyed()) c.win.webContents.send('notice', message)
      }
    }
    if (data.status === 'waiting' || data.status === 'failed') {
      c.recorded = false
      if (c.second && !c.second.isDestroyed()) c.second.close()
    }
    update()
  }

  async function deviceAction(input, saveOffline) {
    if (quitting) throw Error('应用正在关闭。')
    const record = resolveDevice(store.value.recent, input, !!saveOffline)
    const { id } = record
    if (sessions.has(id)) {
      if (saveOffline) throw Error('该设备正在使用，请先关闭远程窗口。')
      return switchTo(id)
    }
    if (pending.has(id)) throw Error('正在处理该设备，请稍后再试。')
    const task = (saveOffline ? saveOffline(input, record) : connect(input, record))
      .finally(() => { input.password = '' })
    pending.set(id, task)
    try { return await task } finally {
      pending.delete(id)
      if (!quitting && !sessions.size && !pending.size) focus(home)
    }
  }

  async function shutdown() {
    quitting = true
    for (const c of sessions.values()) c.monitor.close()
    await Promise.allSettled([...pending.values(), ...writes])
    await Promise.all([...sessions.values()].map(release))
    await Promise.all([...stopping, store.flush(), vault.flush()])
  }

  return {
    get: id => sessions.get(id),
    occupied: () => sessions.size + pending.size > 0,
    busy, tabs, switchTo, deviceAction, setOptions, status, refreshMonitors, shutdown
  }
}

module.exports = { createSessionManager }
