// @ts-check
/** @import { Ping, PingSample } from '../../../../contracts/ipc.ts' */
const { connectTime } = require('./network.cjs')

const interval = 30000
const historyLimit = 20
const round = n => Math.round(n * 10) / 10

/**
 * @param {PingSample[]} samples
 * @returns {Omit<Ping, 'samples' | 'backup' | 'auto' | 'checking'>}
 */
function summarize(samples) {
  const latest = samples.at(-1)
  const ms = latest?.ms ?? null
  const level = !latest ? 'idle' : ms === null ? 'failed' : ms < 60 ? 'good' : ms < 150 ? 'fair' : 'slow'
  const valid = samples.filter(sample => sample.ms !== null).map(sample => sample.ms)
  // Measure variation between adjacent completed handshakes. Never turn a
  // timeout into a 0 ms measurement, or bridge a gap in the series.
  const deltas = []
  for (let i = 1; i < samples.length; ++i) {
    const a = samples[i-1].ms, b = samples[i].ms
    if (a !== null && b !== null) deltas.push(Math.abs(a - b))
  }
  const mean = list => list.length ? round(list.reduce((a, b) => a + b, 0) / list.length) : null
  return {
    ms, level, at: latest?.at ?? 0, error: latest?.error ?? null,
    failures: samples.length - valid.length, avg: mean(valid), jitter: mean(deltas),
    min: valid.length ? Math.min(...valid) : null,
    max: valid.length ? Math.max(...valid) : null
  }
}

// One owner per device. Only an established session schedules more samples.
// Main and secondary display windows share the same in-flight operation.
function createMonitor({ address, backup = false, auto = true, initial = undefined, publish,
  measure = connectTime, now = Date.now }) {
  const target = { host: address.host, port: address.port }
  const matches = other => other && target.port === other.port &&
    target.host.toLowerCase() === other.host.toLowerCase()
  /** @type {PingSample[]} */
  let samples = []
  if (Number.isFinite(initial?.ms)) samples.push({ at: initial.at, ms: initial.ms, error: null })
  let live = false, closed = false, timer, current
  /** @returns {Ping} */
  const snapshot = () => ({ ...summarize(samples), samples, backup, auto, checking: !!current })
  const announce = () => { if (!closed) publish(snapshot()) }

  function schedule() {
    clearTimeout(timer)
    if (closed || current || !live || !auto) return
    const next = samples.length ? samples.at(-1).at + interval - now() : 0
    if (next <= 0) void check()
    else {
      timer = setTimeout(check, Math.min(interval, next))
      timer.unref?.()
    }
  }
  function check() {
    if (closed) return Promise.resolve(snapshot())
    if (current) return current.promise
    clearTimeout(timer)
    const controller = new AbortController()
    const run = { controller }
    current = run
    run.promise = Promise.resolve().then(async () => {
      if (current !== run) return snapshot()
      let ms = null
      /** @type {PingSample['error']} */
      let error = null
      try {
        ms = await measure(target, controller.signal)
      } catch (err) {
        const timeout = err && typeof err === 'object' && 'code' in err && err.code === 'ETIMEDOUT'
        error = timeout ? 'timeout' : 'failed'
      }
      if (closed || current !== run) return snapshot()
      current = null
      /** @type {PingSample} */
      const reading = { at: now(), ms, error }
      samples = [...samples, reading].slice(-historyLimit)
      announce()
      schedule()
      return snapshot()
    })
    announce()
    return run.promise
  }
  function cancel() {
    clearTimeout(timer)
    const old = current
    current = null
    old?.controller.abort()
  }
  function configure(connected, enabled) {
    if (closed || (live === connected && auto === enabled)) return
    if ((live && !connected) || (auto && !enabled)) cancel()
    live = connected
    auto = enabled
    schedule()
    if (!current) announce()
  }
  function close() {
    closed = true
    cancel()
  }
  return { snapshot, matches, check, configure, close }
}

module.exports = { createMonitor, summarize }
