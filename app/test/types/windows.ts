import type { createSessionManager, LiveSession, Prepared } from '../../electron/main/application/session-manager.ts'
import type { registerActions } from '../../electron/main/ipc/register.ts'
import type { createWindowManager } from '../../electron/main/windows/window-manager.cjs'
import type { WindowEntry } from '../../electron/main/windows/types.ts'

// Keep both consumers aligned with the actual window manager, including
// builds which do not execute the Electron entry point.
declare const windows: ReturnType<typeof createWindowManager>
declare const prepared: Prepared
declare const entry: WindowEntry
declare const signal: AbortSignal
export const sessions: Parameters<typeof createSessionManager>[0]['windows'] = windows
export const ipc: Parameters<typeof registerActions>[0]['windows'] = windows
export const opening: Promise<WindowEntry> = windows.open(prepared, () => {})
windows.show(entry, signal)
windows.send(entry.c, 'viewer-fullscreen', true)

// @ts-expect-error A window alone lacks its owner and file actions.
windows.show({ win:entry.win }, signal)
// @ts-expect-error The primary may still be opening on a prepared owner.
export const live: LiveSession = entry.c
// @ts-expect-error Event payloads must match the viewer channel.
windows.send(entry.c, 'viewer-fullscreen', 'yes')
// @ts-expect-error The engine provides a one-shot handoff, never a mutable field.
entry.c.engine.cookie = ''
