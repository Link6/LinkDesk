// @ts-check
import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { el } from '../components/dialog.js'
import { desktopApi, invoke } from '../services/desktop.js'

export function useHomeState() {
  const [state, setState] = useState({ devices: [], sessions: [], recent: [], preferences: {}, problem: '' })
  const [refreshing, setRefreshing] = useState(false)
  const [message, setMessage] = useState('')
  const timer = useRef(null)
  const refreshTimer = useRef(null)

  const notice = useCallback((text) => {
    clearTimeout(timer.current)
    setMessage(text)
    timer.current = setTimeout(() => setMessage(''), 5000)
  }, [])

  function applySnapshot(next) {
    const focused = document.activeElement
    const row = focused?.closest('.device')
    flushSync(() => setState(next))
    if (!row || !(focused instanceof HTMLElement)) return
    if (!focused.isConnected || focused.hidden) el('search').focus({ preventScroll: true })
    else if (document.activeElement !== focused) focused.focus({ preventScroll: true })
  }
  async function reload() {
    applySnapshot(await invoke('snapshot'))
  }
  useEffect(() => {
    const unsubscribe = desktopApi.onDevices(applySnapshot)
    const off = desktopApi.onNotice(notice)
    reload().catch((error) => notice(error instanceof Error ? error.message : String(error)))
    return () => {
      unsubscribe()
      off()
      clearTimeout(timer.current)
      clearTimeout(refreshTimer.current)
    }
  }, [])

  async function refresh() {
    if (refreshing) return
    setRefreshing(true)
    try {
      await invoke('refresh')
    } catch (error) {
      notice(error instanceof Error ? error.message : String(error))
    } finally {
      refreshTimer.current = setTimeout(() => setRefreshing(false), 850)
    }
  }
  return { state, notice, message, reload, refresh, refreshing }
}
