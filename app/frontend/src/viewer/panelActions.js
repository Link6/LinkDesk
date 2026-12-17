import { createHealth } from './Health.jsx'
import { formatSize } from '../formatSize.js'

function remainingTime(seconds) {
  if (seconds < 60) return seconds + ' 秒'
  if (seconds < 3600) {
    const rest = seconds % 60
    return Math.floor(seconds / 60) + ' 分' + (rest ? ' ' + rest + ' 秒' : '')
  }
  const minutes = Math.ceil(seconds / 60)
  const rest = minutes % 60
  return Math.floor(minutes / 60) + ' 小时' + (rest ? ' ' + rest + ' 分' : '')
}

// Use the same accumulated file bytes for size, progress, speed and ETA.
// A new item resets its own counter. The final chunk may be reported twice.
function transferMeter() {
  let index = -1, bytes = 0, transferred = 0, lastData = 0
  let batch, speed
  const samples = []

  function read(now) {
    if (!samples.length) return {}
    if (now - samples.at(-1).at >= 250) {
      samples.push({ at: now, transferred })
      while (samples.length > 2 && now - samples[1].at >= 1500) samples.shift()
      const start = samples[0]
      speed = now - lastData >= 1500 ? 0 : (transferred - start.transferred) * 1000 / (now - start.at)
    }
    let fileSpeed = '计算中…'
    if (speed != null) {
      const units = ['B/s', 'KB/s', 'MB/s', 'GB/s']
      let value = speed, unit = 0
      while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++ }
      fileSpeed = value.toFixed(unit && value < 100 ? 1 : 0) + ' ' + units[unit]
    }
    let fileEta = '—'
    if (batch != null && transferred === batch) fileEta = '0 秒'
    else if (batch != null && speed > 0) fileEta = remainingTime(Math.ceil((batch - transferred) / speed))
    return { fileSpeed, fileEta }
  }

  /** @param {import('../../../../contracts/viewer-ui.ts').TransferProgress} data */
  function add({ index:file, count, bytes:current, total, batchTotal }) {
    const now = performance.now()
    if (file !== index) { index = file; bytes = 0 }
    if (current > bytes) {
      transferred += current - bytes
      bytes = current
      lastData = now
    }
    if (!samples.length) samples.push({ at: now, transferred })
    batch = batchTotal === undefined && count === 1 ? total : batchTotal
    if (batch != null && batch < transferred) batch = null
    const progress = batch ? transferred / batch :
      batch === null ? 0 : (file + (total ? current / total : 1)) / count
    const fileSize = formatSize(transferred) + ' / ' + (batch == null ? '大小未知' : formatSize(batch))
    return { progress, fileSize, unknownTotal:batch === null, ...read(now) }
  }
  return { add, read }
}

// State belongs to this viewer. The host pushes session, transfer and ping
// updates through the returned methods independently of the panel being open.
export function createPanels({
  api, config, notice, save, setZoom, focusSurface, beforeOpen, update, signal, beginTextTransfer, pastePoint
}) {
  const health = createHealth({ api, config, notice, update })
  let page,
    snapshot = {},
    status = 'connecting',
    since,
    busy = false
  let meter, watching
  // A text copy never sends file progress. Only show the meter once the
  // remote has actually offered files, without blocking other UI meanwhile.
  async function watchCopy(result) {
    watching = result
    try {
      const { message, error } = await result
      if (message || error) {
        update({fileState:error || message})
        if (page !== 'share') notice(error || message)
      }
    } catch { notice('无法读取远端剪贴板') }
    finally {
      if (watching === result) {
        watching = undefined
        if (!busy && meter) {
          meter = undefined
          update({ progress:null, fileSpeed:'', fileSize:'', fileEta:'', unknownTotal:false })
        }
      }
    }
  }
  function pasteState(message) {
    busy = !message
    meter = busy ? transferMeter() : undefined
    const fileState = message || '正在接收远端文件…'
    update({fileState, progress:null, fileSpeed:'', fileSize:'', fileEta:'', unknownTotal:false})
    if (page !== 'share') notice(fileState)
  }
  let resolutionPending = false

  function close() {
    page = null
    update({ page })
    tick()
  }
  function dismiss() {
    close()
    focusSurface()
  }
  function show(which) {
    if (page === which) return dismiss()
    beforeOpen()
    page = which
    update({ page })
    tick()
  }
  function switchSession(id) {
    close()
    api.switchSession(id)
  }
  async function release() {
    close()
    const result = await api.command('release')
    focusSurface()
    notice(result.ok ? '已释放远程按键' : result.error)
  }
  function disconnect() {
    close()
    void api.command('disconnect')
  }
  async function setQuality(quality) {
    const result = await save({ quality })
    if (!result.error) notice('已选择画质偏好，下次连接生效')
  }
  async function setAudio(audio) {
    const result = await api.command('audio', { enabled: audio })
    if (signal.aborted) return
    if (result.ok) await save({ audio })
    else notice(result.error || '当前连接不支持声音')
  }
  async function setResolution(value) {
    const { resolution } = snapshot
    if (!resolution || !snapshot.connected || snapshot.blocked || resolutionPending ||
        (value !== 'auto' && !resolution.options.includes(value))) return
    resolutionPending = true
    update({ resolutionPending })
    try {
      const result = await api.command('resolution', { value })
      if (signal.aborted) return
      if (result.ok) await save({ resolution: value })
      else notice(result.error)
    } catch {
      notice('无法调整虚拟屏分辨率，请重试')
    } finally {
      resolutionPending = false
      update({ resolutionPending })
    }
  }
  async function transferText(out) {
    const canTransferText = beginTextTransfer()
    if (!canTransferText()) return
    if (!api.clipboard) return notice('剪贴板不可用，请检查本机权限')
    try {
      if (out) {
        const text = await api.clipboard.readText()
        if (!canTransferText()) return
        if (!text) return notice('本机剪贴板中没有文字')
        const answer = await api.command('sendText', { text })
        if (!answer.ok) return notice(answer.error || '未确认文字传送')
      } else {
        const answer = await api.command('copyText')
        if (!canTransferText()) return
        if (!answer.ok || !answer.text) return notice(answer.error || '远端未提供文字')
        await api.clipboard.writeText(answer.text)
      }
      if (canTransferText()) notice(out ? '已发送本机文字' : '已复制远端文字')
    } catch {
      if (canTransferText()) notice('剪贴板不可用，请检查本机权限')
    }
  }
  async function retry() {
    const result = await api.command('retry')
    if (!result.ok) notice(result.error || '可返回连接选项后重试')
  }
  function target(result) {
    if (!result || !Object.hasOwn(result, 'method')) return
    const direct = result.directory === '.' ? '主目录' : result.directory === 'Downloads' ? '下载' : '桌面'
    const fileTarget =
      result.method === 'sftp'
        ? '直传到 ' + config.host + ' · ' + direct
        : result.method === 'shared'
          ? '共享目录 · ' + result.folder
          : '可直传到远端，或使用共享目录'
    update({ fileTarget, folder: result.folder, cached: result.cached })
  }
  /** @param {import('../../../../contracts/viewer-ui.ts').FileRequest} request */
  async function transfer(request) {
    if (signal.aborted) return
    if (request.type === 'cancel') return api.files(request)
    if (busy) return notice('正在传输，请稍候')
    busy = true
    meter = transferMeter()
    update({ fileState: '准备中…' })
    try {
      const r = await api.files(request.type === 'paste' ? { ...request, point:pastePoint() } : request)
      target(r)
      update({ fileState: r.error || r.message || '' })
      if (page !== 'share' && (r.error || r.message)) notice(r.error || r.message)
    } catch {
      const fileState = '文件操作失败，请重试'
      update({ fileState })
      notice(fileState)
    } finally {
      meter = undefined
      update({ progress: null, fileSpeed: '', fileSize: '', fileEta: '', unknownTotal: false })
      busy = false
      if (!page && request.type !== 'dragOut' && request.type !== 'copyRemote') focusSurface()
    }
  }
  /** @param {import('../../../../contracts/viewer-ui.ts').TransferProgress} data */
  function progress(data) {
    // An invoke reply and a progress notification can cross.
    if (!busy && !watching) return
    if (!meter) {
      meter = transferMeter()
      if (page !== 'share') notice('正在接收远端文件')
    }
    const { name, index, count } = data
    const fileState = index + 1 + '/' + count + ' · ' + name
    update({ fileState, ...meter.add(data) })
  }
  function render(value, current) {
    snapshot = value
    status = current
    if (value.connected && !since) since = Date.now()
    if (status === 'waiting' || status === 'failed') since = 0
    update({ connected: !!value.connected, canAudio: !!value.canAudio, audio: !!value.audio })
    if (config.mode === 'ard' && config.virtualDisplay) {
      const { resolution, width, height } = value
      update({
        resolution, resolutionPixels: width && height ? `${width}×${height}` : ''
      })
    }
    tick()
  }
  function tick() {
    // Keep aging the rate even when the connection stalls.
    if (meter) update(meter.read(performance.now()))
    const retrying = ['failed', 'reconnecting'].includes(status) && !config.secondary && snapshot.status
    const seconds = Math.max(0, Math.ceil((snapshot.retryAt - Date.now()) / 1000))
    update({ retry: retrying ? (seconds ? seconds + ' 秒后自动重连 · ' : '') + '立即重试' : '' })
    health.render(snapshot, status, since, page === 'health')
  }
  return {
    actions: {
      show, dismiss, switchSession, release, disconnect, retry, setAudio, setZoom, setQuality, setResolution, transferText,
      setClipboard: clipboard => save({ clipboard }),
      toggleTools: () => (page && page !== 'workspaces' ? dismiss() : show('picture')),
      selectPage: which => { if (page !== which) show(which) },
      setGlass: glass => save({ glass }),
      /** @param {Exclude<import('../../../../contracts/viewer-ui.ts').FileRequest['type'], 'drop' | 'dragOut' | 'dragEnd'>} type */
      transfer: type => transfer({ type }),
      measure: health.measure,
      setHud: health.setHud
    },
    close, render, tick, progress, target, pasteState,
    ping: health.ping,
    open: () => !!page,
    watchCopy,
    pasteFile: token => transfer({ type:'paste', token }),
    dragOut: token => transfer({ type:'dragOut', token }),
    dropFiles: (files, point) => transfer({ type:'drop', files, ...(point ? {point} : {}) })
  }
}
