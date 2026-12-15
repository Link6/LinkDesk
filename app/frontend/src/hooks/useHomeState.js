// @ts-check
import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useDesktop } from './useDesktop.js'
import { errorMessage } from '../services/client.ts'

/** @typedef {import('../../../../contracts/ipc.ts').Snapshot} Snapshot */
/** @typedef {Pick<Snapshot, 'recent' | 'sessions' | 'devices' | 'problem'>} Lists */
/** @type {Lists & Partial<Omit<Snapshot, 'preferences'>> & { preferences: Partial<Snapshot['preferences']> }} */
const initialState = { devices: [], sessions: [], recent: [], preferences: {}, problem: '' }

export function useHomeState(home) {
  const { invoke, onDevices, onNotice } = useDesktop()
  const [state, setState] = useState(initialState)
  const [refreshing, setRefreshing] = useState(false)
  const [message, setMessage] = useState('')
  const timer = useRef(null)
  const refreshTimer = useRef(null)
  const revision = useRef(0)

  const notice = useCallback((text) => {
    if (!home.current) return
    clearTimeout(timer.current)
    setMessage(text)
    timer.current = setTimeout(() => setMessage(''), 5000)
  }, [home])

  const applySnapshot = useCallback((/** @type {Snapshot} */ next) => {
    const root = home.current
    if (!root) return
    revision.current++
    const doc = root.ownerDocument
    const focused = doc.activeElement
    const row = root.contains(focused) && focused?.closest('.device')
    flushSync(() => setState(next))
    if (!row || !root.isConnected) return
    if (!focused.isConnected || focused.hidden) root.querySelector('#search').focus({ preventScroll: true })
    else if (doc.activeElement !== focused) focused.focus({ preventScroll: true })
  }, [home])

  // A slow read must not overwrite a newer notification or a replacement API's state.
  const reload = useCallback(async () => {
    if (!home.current) return
    const current = ++revision.current
    try {
      const next = await invoke('snapshot')
      if (current === revision.current) applySnapshot(next)
    } catch (error) {
      if (current === revision.current) throw error
    }
  }, [home, invoke, applySnapshot])

  useEffect(() => {
    const unsubscribe = onDevices(applySnapshot)
    const off = onNotice(notice)
    reload().catch((error) => notice(errorMessage(error)))
    return () => {
      revision.current++
      unsubscribe()
      off()
      clearTimeout(timer.current)
      clearTimeout(refreshTimer.current)
    }
  }, [onDevices, onNotice, applySnapshot, reload, notice])

  async function refresh() {
    if (refreshing) return
    setRefreshing(true)
    try {
      await invoke('refresh')
    } catch (error) {
      notice(errorMessage(error))
    } finally {
      if (home.current) refreshTimer.current = setTimeout(() => setRefreshing(false), 850)
    }
  }
  return { state, notice, message, reload, refresh, refreshing }
}
