import { operationError } from '../../../shared/failure.cjs'

export type Action = 'connect' | 'save' | 'forget'
export type DeviceOperations = ReturnType<typeof createDeviceOperations>

// A command may enqueue more writes after an await. Keep it registered from
// admission to completion, including while waiting for a previous connection.
export function createDeviceOperations() {
  const pending = new Map<string, { action: Action, target?: string }>()
  const running = new Set<Promise<void>>()
  const shutdown = new AbortController()
  const { signal } = shutdown

  async function run<T>(work: () => Promise<T>, writes?: Set<Promise<void>>) {
    signal.throwIfAborted()
    const done = Promise.withResolvers<void>()
    running.add(done.promise)
    writes?.add(done.promise)
    try { return await work() }
    finally {
      running.delete(done.promise)
      writes?.delete(done.promise)
      done.resolve()
    }
  }

  function exclusive<T>(id: string, action: Action, work: () => Promise<T>, target?: string) {
    return run(async () => {
      // A new profile has no durable ID until its first write. Another
      // entry point may already be preparing the same target under a different ID.
      if (pending.has(id) || (target && [...pending.values()].some(op => op.target === target))) {
        throw operationError('OPERATION_FAILED', '正在处理该设备，请稍后再试。')
      }
      pending.set(id, { action, target })
      try { return await work() }
      finally { pending.delete(id) }
    })
  }

  function close() {
    shutdown.abort(operationError('CANCELLED', '应用正在关闭。'))
    return Promise.all(running)
  }

  // Only these commands open a window or restore the home window on completion.
  function opening() {
    for (const { action } of pending.values()) if (action === 'connect' || action === 'save') return true
    return false
  }

  return { signal, run, exclusive, close, busy: (id: string) => pending.has(id), opening }
}
