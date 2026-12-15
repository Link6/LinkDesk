import type { Payloads } from '../zdesk/frontend/src/desktopContract.ts'

// The engine owns the wire format so it can still be built on its own.
export * from '../zdesk/frontend/src/desktopContract.ts'

export type CommandArgs = {
  [K in keyof Payloads]: Payloads[K] extends undefined ? [K] : [K, Payloads[K]]
}[keyof Payloads]
