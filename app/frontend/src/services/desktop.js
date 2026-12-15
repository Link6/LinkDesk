// @ts-check
import { desktopApi, invoke } from './client.ts'
export { desktopApi, invoke }
export const macHost = desktopApi.platform === 'darwin'
export const primaryKey = macHost ? '⌘' : 'Ctrl'
export const ariaKey = macHost ? 'Meta' : 'Control'

export function focusSession(id, notice) {
  invoke('focusViewer', id).catch((error) => notice(error instanceof Error ? error.message : String(error)))
}

export async function wake(mac, button, report) {
  button.disabled = true
  try {
    const result = await invoke('wake', mac)
    report(result.message)
  } catch (error) {
    report(error instanceof Error ? error.message : String(error))
  } finally {
    button.disabled = false
  }
}
