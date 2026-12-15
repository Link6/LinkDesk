// @ts-check
import { createContext, useContext, useState } from 'react'
import { errorMessage } from '../services/client.ts'

export const DesktopContext = createContext(/** @type {import('../services/client.ts').DesktopClient | null} */ (null))

export function useDesktop() {
  const desktop = useContext(DesktopContext)
  if (!desktop) throw Error('Home requires a desktop API')
  return desktop
}

export function useWake(report) {
  const { invoke } = useDesktop()
  const [waking, setWaking] = useState(false)

  async function wake(mac) {
    if (waking) return
    setWaking(true)
    try {
      const result = await invoke('wake', mac)
      report(result.message)
    } catch (error) {
      report(errorMessage(error))
    } finally {
      setWaking(false)
    }
  }
  return { wake, waking }
}
