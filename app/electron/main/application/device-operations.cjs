// @ts-check
// A command may enqueue more writes after an await. Keep it registered from
// admission to completion, including while waiting for a previous connection.
function createDeviceOperations() {
  const pending = new Map()
  const running = new Set()
  const shutdown = new AbortController()
  const { signal } = shutdown

  async function run(work, writes = undefined) {
    signal.throwIfAborted()
    const done = Promise.withResolvers()
    running.add(done.promise)
    writes?.add(done.promise)
    try { return await work() }
    finally {
      running.delete(done.promise)
      writes?.delete(done.promise)
      done.resolve(undefined)
    }
  }

  function exclusive(id, action, work) {
    return run(async () => {
      if (pending.has(id)) throw Error('正在处理该设备，请稍后再试。')
      pending.set(id, action)
      try { return await work() }
      finally { pending.delete(id) }
    })
  }

  function close() {
    shutdown.abort(Error('应用正在关闭。'))
    return Promise.all(running)
  }

  // Only these commands open a window or restore the home window on completion.
  function opening() {
    for (const action of pending.values()) if (action === 'connect' || action === 'save') return true
    return false
  }

  return { signal, run, exclusive, close, busy: id => pending.has(id), opening }
}

module.exports = { createDeviceOperations }
