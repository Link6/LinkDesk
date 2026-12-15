import { Health, mountHealth } from './Health.jsx'

const labels = {
  connecting: '连接中',
  connected: '已连接',
  waiting: '等待连接',
  reconnecting: '重新连接',
  failed: '连接失败'
}

export function Panels({ config, view }) {
  const { page } = view
  const transferring = view.progress != null
  // The supplied AppleScript always reads LinkDesk-Windows.png and writes
  // LinkDesk-Mac.png. Keep these roles when both endpoints are Macs.
  const remoteMac = config.mode.startsWith('ard')
  const publishMac = config.platform === 'darwin' && !remoteMac
  const outgoing = publishMac ? 'LinkDesk-Mac.png' : 'LinkDesk-Windows.png'
  const incoming = publishMac ? 'LinkDesk-Windows.png' : 'LinkDesk-Mac.png'

  return (
    <>
      <section id="sheet" hidden={!page}>
        <header>
          <span id="heading">{page === 'workspaces' ? '我的工作区' : '会话工具'}</span>
          <button id="dismiss" aria-label="关闭工具">
            ✕
          </button>
        </header>
        <nav id="sections" hidden={page === 'workspaces'}>
          <button data-page="picture" aria-pressed={page === 'picture'}>
            显示
          </button>
          <button data-page="share" aria-pressed={page === 'share'}>
            传输
          </button>
          <button data-page="health" aria-pressed={page === 'health'}>
            连接
          </button>
        </nav>
        <div id="workspaces" hidden={page !== 'workspaces'}>
          <div id="list">
            {view.sessions.map((item) => (
              <button
                key={item.id}
                className="session"
                aria-pressed={item.id === config.id}
                onClick={() => view.switchSession(item.id)}
              >
                {item.name}
                <span>{(item.id === config.id ? '当前 · ' : '') + (labels[item.status] || '已断开')}</span>
              </button>
            ))}
          </div>
          <div className="row">
            <button id="home">＋ 首页与新连接</button>
          </div>
        </div>
        <div id="picture" hidden={page !== 'picture'}>
          <label>
            显示比例
            <select id="zoom">
              <option value="fit">适应窗口</option>
              <option value="100">100%</option>
              <option value="125">125%</option>
              <option value="150">150%</option>
              <option value="200">200%</option>
            </select>
          </label>
          <label>
            悬浮栏背景
            <select id="glass">
              <option value="clear">全透明</option>
              <option value="frosted">轻磨砂</option>
              <option value="contrast">高对比</option>
            </select>
          </label>
          <label>
            画质偏好
            <select id="quality">
              <option value="auto">自动</option>
              <option value="sharp">文字清晰</option>
              <option value="smooth">流畅优先</option>
              <option value="save">节省流量</option>
            </select>
          </label>
          <label>
            远端声音
            <input id="sound" disabled={!view.canAudio} type="checkbox" />
          </label>
          <p>画质偏好会在下次连接时应用。分辨率、音频与双屏选项取决于连接模式，可在连接前关闭自动开始进行选择。</p>
          <div className="row">
            <button id="gateway">显示器与会话选项</button>
            <button id="release">释放按键</button>
          </div>
        </div>
        <div id="share" hidden={page !== 'share'}>
          <div id="file-card">
            <div className="row">
              <button data-file="send">发送文件</button>
              <button data-file="paste" disabled={view.clipboardOff}>
                粘贴文件
              </button>
            </div>
            <p id="file-target">{view.fileTarget}</p>
            <p>
              {'从本机拖入文件，或复制后在远程画面按 ' +
                (config.platform === 'darwin' ? '⌘V' : 'Ctrl+V') +
                '。发送前可以更改目标。'}
            </p>
          </div>
          <progress id="progress" max="1" hidden={!transferring} value={view.progress ?? 0}></progress>
          <p id="file-state" role="status">
            {view.fileState}
          </p>
          <button data-file="cancel" id="cancel-transfer" hidden={!transferring}>
            取消传输
          </button>
          <button data-file="forget" id="forget-transfer" hidden={!view.cached}>
            清除本次文件传输密码
          </button>
          <label>
            剪贴板
            <select id="clipboard">
              <option value="auto">文字自动同步</option>
              <option value="manual">手动传送</option>
              <option value="off">关闭</option>
            </select>
          </label>
          <div className="row">
            <button id="send-local" disabled={!view.connected || view.clipboardOff}>
              发送本机文字
            </button>
            <button id="read-remote" disabled={!view.connected || view.clipboardOff}>
              取回远端文字
            </button>
          </div>
          <p>接收文件与交换图片需要两端已挂载的共享目录或同步目录。</p>
          <div className="row">
            <button data-file="folder">选择共享目录</button>
            <button data-file="receive">从共享目录接收</button>
          </div>
          <p id="folder">{view.folder || '尚未选择共享目录'}</p>
          <div className="row">
            <button data-file="imageOut" disabled={view.clipboardOff}>
              发布剪贴板图片
            </button>
            <button data-file="imageIn" disabled={view.clipboardOff}>
              {publishMac ? '取回远端图片' : '取回 Mac 图片'}
            </button>
          </div>
          <p>
            {'本机发布到 ' +
              outgoing +
              '，从共享目录取回远端的 ' +
              incoming +
              '。' +
              (remoteMac ? '可搭配随附的 Mac 小工具。' : '')}
          </p>
        </div>
        <Health config={config} view={view} labels={labels} />
      </section>
      <div id="transfer-strip" hidden={!transferring || page === 'share'}>
        <span role="status">{view.fileState}</span>
        <button>取消传输</button>
      </div>
      <button id="retry" hidden={!view.retry}>
        {view.retry}
      </button>
      <div id="health-hud" hidden={!view.hud} data-level={view.level}>
        <span id="hud-ping">{'TCP ' + view.badge}</span>
        <span id="hud-stream">{view.stream}</span>
      </div>
    </>
  )
}

export function mountPanels(root, { api, ui, config, command, notice, save, setZoom, focusSurface, beforeOpen, update }) {
  const element = ui('sheet')
  const retry = ui('retry')
  ui('transfer-strip').querySelector('button').onclick = () => transfer('cancel')
  let page,
    snapshot = {},
    status = 'connecting',
    since,
    busy = false
  const open = () => !!page
  function close() {
    page = null
    update({ page })
    tick()
  }
  function show(which) {
    if (open() && page === which) {
      close()
      focusSurface()
      return
    }
    beforeOpen()
    page = which
    update({ page })
    element.scrollTop = 0
    for (const name of ['quality', 'zoom', 'clipboard', 'glass']) ui(name).value = config[name]
    ui('dismiss').focus({ preventScroll: true })
    render(snapshot, status)
  }
  ui('dismiss').onclick = () => {
    close()
    focusSurface()
  }
  ui('tools').onclick = () => {
    if (open() && page !== 'workspaces') {
      close()
      focusSurface()
    } else show('picture')
  }
  ui('tabs').onclick = () => show('workspaces')
  ui('gateway').onclick = () => {
    close()
    void command('menu')
  }
  ui('release').onclick = async () => {
    close()
    await command('release')
    focusSurface()
    notice('已释放远程按键')
  }
  ui('back').hidden = !!config.secondary
  ui('back').onclick = () => {
    close()
    void command('disconnect')
  }
  ui('home').onclick = () => {
    close()
    void api.switchSession(null)
  }
  element.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      close()
      focusSurface()
    }
  })
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (open() && e.target !== root.host) close()
    },
    true
  )
  for (const b of element.querySelectorAll('[data-page]'))
    b.onclick = () => {
      if (page !== b.dataset.page) show(b.dataset.page)
    }
  ui('zoom').onchange = () => setZoom(ui('zoom').value)
  ui('glass').onchange = async () => {
    const result = await save({ glass: ui('glass').value })
    if (result.error) ui('glass').value = config.glass
  }
  ui('quality').onchange = () => {
    void save({ quality: ui('quality').value })
    notice('已选择画质偏好，下次连接生效')
  }
  ui('sound').onchange = async () => {
    const audio = ui('sound').checked
    const result = await command('audio', { enabled: audio })
    if (result.ok) await save({ audio })
    else notice(result.error || '当前连接不支持声音')
  }
  ui('clipboard').onchange = async () => {
    const mode = ui('clipboard').value
    const result = await command('clipboard', { mode })
    if (!result.ok) return notice(result.error)
    await save({ clipboard: mode })
    render(snapshot, status)
  }
  async function transferText(out) {
    try {
      if (config.clipboard === 'off') return
      if (out) {
        const text = await navigator.clipboard.readText()
        if (!text) return notice('本机剪贴板中没有文字')
        const answer = await command('sendText', { text })
        if (!answer.ok) return notice(answer.error || '未确认文字传送')
      } else {
        const answer = await command('copyText')
        if (!answer.ok || !answer.text) return notice(answer.error || '远端未提供文字')
        await navigator.clipboard.writeText(answer.text)
      }
      notice(out ? '已发送本机文字' : '已复制远端文字')
    } catch {
      notice('剪贴板不可用，请检查本机权限')
    }
  }
  ui('send-local').onclick = () => transferText(true)
  ui('read-remote').onclick = () => transferText(false)
  retry.onclick = async () => {
    const result = await command('retry')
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
  target(config.transfer)
  api.onTarget(target)
  async function transfer(type, files, token) {
    if (type === 'cancel') return api.files({ type })
    if (busy) return notice('正在传输，请稍候')
    busy = true
    update({ fileState: '准备中…' })
    try {
      const r = await api.files({ type, files, token })
      target(r)
      update({ fileState: r.error || r.message || '' })
      if (page !== 'share' && (r.error || r.message)) notice(r.error || r.message)
    } catch {
      update({ fileState: '文件操作失败，请重试' })
      notice(ui('file-state').textContent)
    } finally {
      update({ progress: null })
      busy = false
      if (!open()) focusSurface()
    }
  }
  for (const b of element.querySelectorAll('[data-file]')) b.onclick = () => transfer(b.dataset.file)
  ui('send-files').onclick = () => transfer('send')
  api.onProgress(({ name, index, count, bytes, total }) => {
    // An invoke reply and a webContents.send notification can cross.
    // Never replace a completed result with the last progress tick.
    if (!busy) return
    const progress = (index + (total ? bytes / total : 1)) / count
    const fileState = index + 1 + '/' + count + ' · ' + name + ' · ' + Math.round(progress * 100) + '%'
    update({ progress, fileState })
  })
  window.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  })
  window.addEventListener('drop', (e) => {
    e.preventDefault()
    if (!e.isTrusted) return
    const files = Array.from(e.dataTransfer.files, (f) => api.filePath(f)).filter(Boolean)
    if (!files.length) return
    if (!snapshot.connected || root.host.hasAttribute('data-guarded')) return
    void transfer('drop', files)
  })
  const health = mountHealth({ api, ui, config, notice, show, update })
  function switchSession(id) {
    close()
    void api.switchSession(id)
  }
  function sessions(list) {
    update({ sessions: list || [], switchSession })
  }
  function render(value, current) {
    snapshot = value
    status = current
    if (value.connected && !since) since = Date.now()
    if (status === 'waiting' || status === 'failed') since = 0
    ui('sound').checked = !!value.audio
    update({ connected: !!value.connected, canAudio: !!value.canAudio, clipboardOff: config.clipboard === 'off' })
    tick()
  }
  function tick() {
    const retrying = ['failed', 'reconnecting'].includes(status) && !config.secondary && snapshot.status
    const seconds = Math.max(0, Math.ceil((snapshot.retryAt - Date.now()) / 1000))
    update({ retry: retrying ? (seconds ? seconds + ' 秒后自动重连 · ' : '') + '立即重试' : '' })
    health(snapshot, status, since, page === 'health')
  }
  sessions(config.sessions)
  setInterval(tick, 1000)
  return { render, open, close, sessions, pasteFile: (token) => transfer('paste', undefined, token) }
}
