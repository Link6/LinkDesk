import type { EngineTarget } from './endpoint.ts'
import gateway from './gateway.cjs'

import type { FileClipboard } from '../files/remote-files.ts'
import type { OpenCopy } from '../files/apple-copy.ts'

export type Engine = {
  openFileCopy?: OpenCopy
  fileClipboard?: FileClipboard
  readonly origin: string
  takeCookie(): string
  readonly closed: Promise<boolean>
  stop(): Promise<void>
}

// Only the gateway sees the N-API handle. The application owns a single
// asynchronous stop operation and can observe completion independently.
export type NativeGateway = FileClipboard & {
  openFileCopy: OpenCopy
  readonly origin: string
  takeCookie(): string
  closed(): Promise<boolean>
  stop(): void
}
export type NativeModule = {
  start(input: EngineTarget & { logo: string }): Promise<NativeGateway>
}

export type PrepareEngine = (signal: AbortSignal) => Promise<(input: EngineTarget) => Promise<Engine>>

// Verify the native module before reading a saved password. A shutdown may
// arrive during either the verification or the non-cancellable native start.
export function createEngineAdapter(load: () => Promise<NativeModule>): PrepareEngine {
  return async signal => {
    signal.throwIfAborted()
    const native = await load()
    signal.throwIfAborted()
    return async input => {
      try {
        signal.throwIfAborted()
        const engine = await gateway.startGateway(native, input)
        if (signal.aborted) {
          await engine.stop()
          signal.throwIfAborted()
        }
        return engine
      } finally {
        input.password = ''
      }
    }
  }
}
