import type { HomeEvents } from '../../../../contracts/channels.ts'
import type { Prepared } from '../application/session-manager.ts'
import type { desktopFeatures, runtime } from '../connection/runtime.cjs'
import type { Diagnostics } from '../diagnostics.ts'
import type { transfers } from '../files/transfer.ts'

export type WindowOptions = {
  features?: ReturnType<typeof desktopFeatures>
  caption: ReturnType<typeof runtime>['caption']
  viewerPreload: string
  notify(channel: 'notice', message: HomeEvents['notice']): void
  report?: Diagnostics['report']
  isQuitting(): boolean
}

// The window exists before the manager records the primary on its owner.
// A secondary keeps that same owner and has a different win and transfer UI.
export type WindowEntry = {
  win: Electron.BrowserWindow
  c: Prepared
  secondary: boolean
  files: ReturnType<typeof transfers>
  draft?: boolean
  modifiers?(remote: boolean): void
  retired?: boolean
  reviewing?: boolean
  confirmed?: boolean
  restore?: { bounds: Electron.Rectangle, maximized: boolean } | null
}
