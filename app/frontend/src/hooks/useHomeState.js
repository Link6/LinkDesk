// @ts-check
import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { el } from '../components/dialog.js'
import { useDesktop } from './useDesktop.js'
import { errorMessage } from '../services/client.ts'

/** @typedef {import('../../../../contracts/ipc.ts').Snapshot} Snapshot */
/** @typedef {Pick<Snapshot, 'recent' | 'sessions' | 'devices' | 'problem'>} Lists */
/** @type {Lists & Partial<Omit<Snapshot, 'preferences'>> & { preferences: Partial<Snapshot['preferences']> }} */
const initialState = { devices: [], sessions: [], recent: [], preferences: {}, problem: '' }

export function useHomeState() {
  const { invoke, onDevices, onNotice } = useDesktop()
  const [state, setState] = useState(initialState)
  const [refreshing, setRefreshing] = useState(false)
  const [message, setMessage] = useState('')
  const timer = useRef(null)
  const refreshTimer = useRef(null)
  const revision = useRef(0)

  const notice = useCallback((text) => {
    clearTimeout(timer.current)
    setMessage(text)
    timer.current = setTimeout(() => setMessage(''), 5000)
  }, [])

  const applySnapshot = useCallback((/** @type {Snapshot} */ next) => {
    revision.current++
    const focused = document.activeElement
    const row = focused?.closest('.device')
    flushSync(() => setState(next))
    if (!row || !(focused instanceof HTMLElement)) return
    if (!focused.isConnected || focused.hidden) el('search').focus({ preventScroll: true })
    else if (document.activeElement !== focused) focused.focus({ preventScroll: true })
  }, [])

  // A slow read must not overwrite a newer notification or a replacement API's state.
  const reload = useCallback(async () => {
    const current = ++revision.current
    try {
      const next = await invoke('snapshot')
      if (current === revision.current) applySnapshot(next)
    } catch (error) {
      if (current === revision.current) throw error
    }
  }, [invoke, applySnapshot])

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
      refreshTimer.current = setTimeout(() => setRefreshing(false), 850)
    }
  }
  return { state, notice, message, reload, refresh, refreshing }
}
