import type { Args, DesktopActions, DesktopApi, Failure, Name, Output, Snapshot, Update } from '../../../../contracts/ipc.ts'
import { isFailureCode, operationError } from '../../../shared/failure.cjs'

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isFailure(value: unknown): value is Failure {
  return !!value && typeof value === 'object' && 'error' in value && typeof value.error === 'string'
}

export function createDesktopClient(api: DesktopApi) {
  const macHost = api.platform === 'darwin'
  const methods: DesktopActions = api

  async function invoke<K extends Name>(action: K, ...args: Args<K>): Promise<Output<K>> {
    const result = await methods[action](...args)
    if (isFailure(result)) {
      const code = isFailureCode(result.code) ? result.code : 'OPERATION_FAILED'
      throw operationError(code, result.error)
    }
    return result
  }

  return {
    invoke,
    onDevices: (listener: (snapshot: Snapshot) => void) => api.onDevices(listener),
    onNotice: (listener: (message: string) => void) => api.onNotice(listener),
    onUpdate: (listener: (update: Update) => void) => api.onUpdate(listener),
    focusSession(id: string, notice: (message: string) => void) {
      invoke('focusViewer', id).catch((error) => notice(errorMessage(error)))
    },
    macHost,
    primaryKey: macHost ? '⌘' : 'Ctrl',
    ariaKey: macHost ? 'Meta' : 'Control'
  }
}

export type DesktopClient = ReturnType<typeof createDesktopClient>
