import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { FailureCode } from '../../../contracts/ipc.ts'
import { requests } from './ipc/requests.ts'

type Source = keyof typeof requests | 'startup' | 'shutdown' | 'session' | 'window'
type Report = (source: Source, code: FailureCode) => void
const codes: Record<FailureCode, true> = {
  INVALID_REQUEST:true, CONNECTION_FAILED:true, CONNECTION_TIMEOUT:true, AUTH_FAILED:true,
  SESSION_CLOSED:true, ENGINE_EXITED:true, TRANSFER_FAILED:true, STORAGE_ERROR:true,
  UPDATE_FAILED:true, CANCELLED:true, WINDOW_EXITED:true, OPERATION_FAILED:true
}
const sources = new Set([...Object.keys(requests), 'startup', 'shutdown', 'session', 'window'])

// Log only fixed identifiers. No message, stack, device, path or request ever
// enters the queue. Keep at most one previous file and bound pending work.
export function createDiagnostics(directory: string, limit = 256 * 1024) {
  const file = join(directory, 'events.jsonl')
  let queue = Promise.resolve()
  let pending = 0
  async function append(line: string) {
    await mkdir(directory, { recursive:true, mode:0o700 })
    const size = await stat(file).then(info => info.size, (error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return 0
    })
    if (size && size + Buffer.byteLength(line) > limit) await rename(file, file + '.1')
    await appendFile(file, line, { mode:0o600 })
  }
  const report: Report = (source, code) => {
    if (pending >= 128 || !sources.has(source) || typeof code !== 'string' || !Object.hasOwn(codes, code)) return
    const line = JSON.stringify({ at:new Date().toISOString(), source, code }) + '\n'
    pending++
    queue = queue.then(() => append(line))
      .catch(() => { /* Diagnostics must never interrupt an operation or retry recursively. */ })
      .finally(() => { pending-- })
  }
  return { report, flush: () => queue }
}

export type Diagnostics = ReturnType<typeof createDiagnostics>
