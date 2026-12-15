import type { DeviceRequest } from '../../../contracts/device.ts'
import type { Output, Snapshot } from '../../../contracts/ipc.ts'
import type { DeviceOperations } from '../../electron/main/application/device-operations.ts'
import type { DeviceService } from '../../electron/main/application/device-service.ts'
import type { LiveSession, SessionManager } from '../../electron/main/application/session-manager.ts'
import type { Profile, Store, Vault } from '../../electron/main/application/storage.ts'

// Compile only. The two device entry points share a command queue but return
// distinct results. Persisted profiles cannot carry transient IPC state.
declare const request: DeviceRequest
declare const record: Profile
declare const devices: DeviceService
declare const sessions: SessionManager
declare const session: LiveSession
declare const operations: DeviceOperations
declare const store: Store
declare const vault: Vault

export const connecting: Promise<void> = sessions.deviceAction(request)
export const saving: Promise<Output<'saveDevice'>> = sessions.deviceAction(request, devices.saveOffline)
export const queued: Promise<Snapshot> = operations.run(async () => devices.snapshot())
sessions.setOptions(session, { zoom: 'fit' })
// @ts-expect-error A device request may not have a durable ID yet.
devices.saveOffline(request, request)
// @ts-expect-error Only a save returns profile metadata.
export const incorrectSave: Promise<Output<'saveDevice'>> = sessions.deviceAction(request)
// @ts-expect-error Device mutations must go through a supported operation.
operations.exclusive(record.id, 'unknown', async () => {})
// @ts-expect-error A tab does not own the monitor, window or pending writes.
sessions.setOptions(session.active, { zoom: 'fit' })
// @ts-expect-error Zoom values must match the shared settings contract.
sessions.setOptions(session, { zoom: 'unsupported' })
// @ts-expect-error The password indicator exists only on the home snapshot.
store.value.recent[0].passwordSaved
// @ts-expect-error A ticket is not yet a sealed pending write.
vault.commit(vault.begin(record), record)
