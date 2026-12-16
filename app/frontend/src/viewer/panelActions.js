import { createHealth } from './Health.jsx'

// State belongs to this viewer. The host pushes session, transfer and ping
// updates through the returned methods independently of the panel being open.
export function createPanels({
  api, config, notice, save, setZoom, focusSurface, beforeOpen, update, signal, beginTextTransfer
}) {
  const health = createHealth({ api, config, notice, update })
  let page,
    snapshot = {},
    status = 'connecting',
    since,
    busy = false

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
    update({ fileState: '准备中…' })
    try {
      const r = await api.files(request)
      target(r)
      update({ fileState: r.error || r.message || '' })
      if (page !== 'share' && (r.error || r.message)) notice(r.error || r.message)
    } catch {
      const fileState = '文件操作失败，请重试'
      update({ fileState })
      notice(fileState)
    } finally {
      update({ progress: null })
      busy = false
      if (!page) focusSurface()
    }
  }
  /** @param {import('../../../../contracts/viewer-ui.ts').TransferProgress} data */
  function progress({ name, index, count, bytes, total }) {
    // An invoke reply and a progress notification can cross.
    if (!busy) return
    const progress = (index + (total ? bytes / total : 1)) / count
    const fileState = index + 1 + '/' + count + ' · ' + name + ' · ' + Math.round(progress * 100) + '%'
    update({ progress, fileState })
  }
  function render(value, current) {
    snapshot = value
    status = current
    if (value.connected && !since) since = Date.now()
    if (status === 'waiting' || status === 'failed') since = 0
    update({ connected: !!value.connected, canAudio: !!value.canAudio, audio: !!value.audio })
    tick()
  }
  function tick() {
    const retrying = ['failed', 'reconnecting'].includes(status) && !config.secondary && snapshot.status
    const seconds = Math.max(0, Math.ceil((snapshot.retryAt - Date.now()) / 1000))
    update({ retry: retrying ? (seconds ? seconds + ' 秒后自动重连 · ' : '') + '立即重试' : '' })
    health.render(snapshot, status, since, page === 'health')
  }
  return {
    actions: {
      show, dismiss, switchSession, release, disconnect, retry, setAudio, setZoom, setQuality, transferText,
      setClipboard: clipboard => save({ clipboard }),
      toggleTools: () => (page && page !== 'workspaces' ? dismiss() : show('picture')),
      selectPage: which => { if (page !== which) show(which) },
      setGlass: glass => save({ glass }),
      /** @param {Exclude<import('../../../../contracts/viewer-ui.ts').FileRequest['type'], 'drop'>} type */
      transfer: type => transfer({ type }),
      measure: health.measure,
      setHud: health.setHud
    },
    close, render, tick, progress, target,
    ping: health.ping,
    open: () => !!page,
    pasteFile: token => transfer({ type:'paste', token }),
    dropFiles: files => transfer({ type:'drop', files })
  }
}
