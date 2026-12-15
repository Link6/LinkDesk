import type { Args, DesktopApi, Name, Output } from '../../../../contracts/ipc.ts'

declare global {
  interface Window { desktop: DesktopApi }
}
export const desktopApi = window.desktop

export async function invoke<K extends Name>(action: K, ...args: Args<K>): Promise<Output<K>> {
  const call: DesktopApi[K] = desktopApi[action]
  const result = await (call as (...input: Args<K>) => Promise<Output<K> | {error: string}>)(...args)
  if (result && typeof result === 'object' && 'error' in result) throw Error(result.error)
  return result as Output<K>
}
