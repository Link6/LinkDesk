import type { Args, DesktopApi, Name, Output, Snapshot } from '../../../../contracts/ipc.ts'

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createDesktopClient(api: DesktopApi) {
  const macHost = api.platform === 'darwin'

  async function invoke<K extends Name>(action: K, ...args: Args<K>): Promise<Output<K>> {
    type Call = (...input: Args<K>) => Promise<Output<K> | { error: string }>
    const result = await (api[action] as Call)(...args)
    if (result && typeof result === 'object' && 'error' in result) throw Error(result.error)
    return result as Output<K>
  }

  return {
    invoke,
    onDevices: (listener: (snapshot: Snapshot) => void) => api.onDevices(listener),
    onNotice: (listener: (message: string) => void) => api.onNotice(listener),
    focusSession(id: string, notice: (message: string) => void) {
      invoke('focusViewer', id).catch((error) => notice(errorMessage(error)))
    },
    macHost,
    primaryKey: macHost ? '⌘' : 'Ctrl',
    ariaKey: macHost ? 'Meta' : 'Control'
  }
}

export type DesktopClient = ReturnType<typeof createDesktopClient>
