import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { errorMessage } from '../services/client.ts'
import { useDesktop } from './useDesktop.js'

/** @typedef {import('../../../../contracts/ipc.ts').Ping} Ping */
/** @typedef {import('../../../../contracts/ipc.ts').Snapshot} Snapshot */

// Measurements are owned by the main process. The timer below only ages
// existing readings, even if no device discovery updates arrive for a while.
const pingLifetime = 90000

function duration(value) {
  if (!Number.isFinite(value) || value < 0) return '—'
  return Number(value.toFixed(1)) + ' ms'
}

/** @param {Ping | undefined} ping */
function pingReport(ping, pending, now) {
  const checking = pending || !!ping?.checking
  const stale = !!ping?.at && now - ping.at >= pingLifetime
  const route = ping?.backup ? '备用地址' : '主地址'
  const count = ping?.samples?.length || 0
  const failures = count ? ping.failures + ' / ' + count : '—'
  const avg = duration(ping?.avg)
  const jitter = duration(ping?.jitter)
  const level = checking ? 'checking' : stale ? 'stale' : ping?.level || 'idle'
  const value = checking
    ? '检测中…'
    : !ping?.at
      ? '未检测'
      : ping.error === 'timeout'
        ? '超时'
        : ping.error
          ? '连接失败'
          : duration(ping.ms)
  const stamp = ping?.at ? new Date(ping.at).toLocaleString('zh-CN', { hour12: false }) : ''
  const latest = stale && !checking ? '过期 · ' + value : value
  const summary = ['TCPing · ' + route + ' · ' + latest]
  if (count) summary.push('平均 ' + avg + ' · 抖动 ' + jitter + ' · 失败 / 采样 ' + failures)
  if (stamp) summary.push('上次检测 ' + stamp)
  return { checking, route, avg, jitter, failures, level, latest, stamp, summary: summary.join('\n') }
}

/** @param {Pick<Snapshot, 'recent' | 'sessions'>} state */
export function useReadings(state, notice) {
  const { invoke } = useDesktop()
  const dialog = useRef(/** @type {HTMLDialogElement | null} */ (null))
  const [pending, setPending] = useState(new Set())
  const [error, setError] = useState('')
  // Pick the deadline and render every label against the same instant.
  // If it expires during commit, schedule an immediate refresh instead of
  // dropping the deadline when the effect runs.
  const now = Date.now()
  let next = Infinity
  for (const device of [...state.recent, ...state.sessions]) {
    const expires = device.ping?.at + pingLifetime
    if (expires > now) next = Math.min(next, expires)
  }
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!Number.isFinite(next)) return
    const timer = setTimeout(() => setTick(value => value + 1), Math.max(0, next - Date.now() + 1))
    return () => clearTimeout(timer)
  }, [next, tick])

  async function measure(id) {
    if (pending.has(id)) return
    flushSync(() => setPending((ids) => new Set(ids).add(id)))
    setError('')
    try {
      // The main process publishes fresh readings with the device snapshot.
      await invoke('testPing', id)
    } catch (error) {
      if (!dialog.current) return
      const message = errorMessage(error)
      if (dialog.current.open) setError(message)
      else notice(message)
    } finally {
      setPending((ids) => {
        const next = new Set(ids)
        next.delete(id)
        return next
      })
    }
  }
  return {
    dialog,
    error,
    measure,
    report: (/** @type {{id: string, ping?: Ping}} */ device) => pingReport(device.ping, pending.has(device.id), now),
    open() {
      setError('')
      dialog.current.showModal()
    }
  }
}
