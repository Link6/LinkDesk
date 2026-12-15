import { bridgeVersion, events, phases, type Payloads, type Reply, type ViewerState } from '../../../../contracts/viewer.ts'

type Call = {
  [K in keyof Payloads]: Payloads[K] extends undefined ? [K] : [K, Payloads[K]]
}[keyof Payloads]
type Result = Reply | { ok: false; error: string }

function decode(event: Event) {
  const detail = (event as CustomEvent<unknown>).detail
  if (typeof detail !== 'string') return
  try { return JSON.parse(detail) } catch { return }
}

// Only the engine owns connection state. The input surface can temporarily
// disappear during a repaint without ending the session.
export function createBridge(doc: Document, timeoutMs = 9000) {
  let sequence = 0
  let disposed = false
  const closed = { ok:false, error:'远程窗口已关闭。' } as const
  const pending = new Map<number, (reply: Result) => void>()
  const ready = () => doc.documentElement.dataset.linkdeskProtocol === bridgeVersion
  function command(...[action, args]: Call): Promise<Result> {
    if (disposed) return Promise.resolve(closed)
    const id = ++sequence
    return new Promise(resolve => {
      const timeout = setTimeout(() => {
        pending.delete(id)
        resolve({ ok:false, error:'远程会话未响应，请重试' })
      }, timeoutMs)
      pending.set(id, result => {
        clearTimeout(timeout)
        pending.delete(id)
        resolve(result)
      })
      doc.dispatchEvent(new CustomEvent(events.command, { detail: JSON.stringify({ ...args, id, action }) }))
    })
  }
  function listen(onState: (s: ViewerState) => void, configure: () => void, second: () => void) {
    const result = (event: Event) => {
      const reply = decode(event)
      if (!Number.isSafeInteger(reply?.id) || typeof reply.ok !== 'boolean') return
      if (!reply.ok && typeof reply.error !== 'string') return
      if (reply.text !== undefined && typeof reply.text !== 'string') return
      pending.get(reply.id)?.(reply)
    }
    const state = (event: Event) => {
      if (!ready()) return
      const data = decode(event)
      if (!phases.includes(data?.phase) || typeof data.blocked !== 'boolean' ||
          data.connected !== (data.phase === 'connected')) return
      onState(data)
    }
    const display = (event: Event) => {
      if ((event as CustomEvent).detail === '2') second()
    }
    const start = () => { if (ready()) configure() }
    doc.addEventListener(events.result, result)
    doc.addEventListener(events.state, state)
    doc.addEventListener(events.display, display)
    doc.addEventListener(events.ready, start)
    start()
    return () => {
      disposed = true
      doc.removeEventListener(events.result, result)
      doc.removeEventListener(events.state, state)
      doc.removeEventListener(events.display, display)
      doc.removeEventListener(events.ready, start)
      for (const finish of pending.values()) finish(closed)
    }
  }
  return { command, listen, ready }
}
