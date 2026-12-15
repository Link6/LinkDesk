import { memo } from 'react'

// The main process owns the probes, sample window and statistics. Rendering
// once a second only ages the display and advances the session clock.
function tcpDuration(n) {
  return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(1)) + ' ms' : '—'
}
const tcpClock = new Intl.DateTimeFormat('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
  .format
function tcpReading(ping, pending, now) {
  const checking = pending || ping.checking
  const stale = ping.at && now - ping.at >= 90000
  const level = checking ? 'checking' : !ping.at ? 'idle' : stale ? 'stale' : ping.level
  const value = checking
    ? '检测中…'
    : !ping.at
      ? '未检测'
      : ping.error === 'timeout'
        ? '超时'
        : ping.error
          ? '失败'
          : tcpDuration(ping.ms)
  const label = {
    idle: '等待检测',
    checking: '正在检测',
    good: '快速',
    fair: '一般',
    slow: '较慢',
    failed: '本次检测失败',
    stale: '历史读数'
  }[level]
  return { level, value, label, badge: level === 'stale' ? '历史 ' + value : value }
}

// Sample order, not elapsed time, defines horizontal spacing. A failed
// measurement breaks the line and gets a cross, never a synthetic zero.
const Chart = memo(function Chart(/** @type {{ samples: import('../../../../contracts/ipc.ts').PingSample[] }} */ { samples }) {
  const ok = (point) => !point.error && Number.isFinite(point.ms) && point.ms >= 0
  const peak = Math.max(5, ...samples.filter(ok).map((p) => p.ms))
  const top = Math.ceil(peak / 5) * 5
  const areas = [],
    markers = []
  let segment = []
  function finish() {
    if (segment.length >= 2) {
      const path = 'M' + segment.map(([x, y]) => x + ' ' + y).join('L')
      areas.push(
        <g key={segment[0][0]}>
          <path fill="url(#net-fill)" d={path + 'V60H' + segment[0][0] + 'Z'} />
          <path fill="none" stroke="#a4dcff" strokeWidth="2" strokeLinejoin="round" d={path} />
        </g>
      )
    }
    segment = []
  }
  samples.forEach((sample, i) => {
    const x = samples.length === 1 ? 176 : Math.round(36 + (i * 281) / (samples.length - 1))
    const time = sample.at ? tcpClock(sample.at) + ' · ' : ''
    if (!ok(sample)) {
      finish()
      markers.push(
        <path key={i} stroke="#ff9fbf" strokeWidth="2" strokeLinecap="round" d={'M' + (x - 3) + ' 51l6 6m-6 0l6 -6'}>
          <title>{time + (sample.error === 'timeout' ? '超时' : '失败')}</title>
        </path>
      )
      return
    }
    const y = Math.round(56 - (48 * sample.ms) / top)
    segment.push([x, y])
    const last = i === samples.length - 1
    markers.push(
      <circle key={i} className="sample" cx={x} cy={y} r={last ? 4 : 2.7} fill={last ? 'var(--signal)' : '#bde6ff'}>
        <title>{time + tcpDuration(sample.ms)}</title>
      </circle>
    )
  })
  finish()
  return (
    <>
      <g fontSize="10" fill="#b4c4dc">
        <text x="0" y="10">
          {top}
        </text>
        <text x="0" y="59">
          0
        </text>
      </g>
      {areas}
      {markers}
    </>
  )
})

function tcpAdvice(ping, level, state, status) {
  if (state.error) return state.error
  if (status === 'reconnecting') return '正在恢复远程会话，请稍候再测。'
  if (level === 'failed')
    return '新建连接' + (ping.error === 'timeout' ? '超时' : '失败') + '，现有会话仍可能正常。可稍后重测并检查网络。'
  if (state.connected && (state.queueMs >= 80 || state.drawMs >= 50)) {
    return '本机绘制耗时较长，可减少本机图形负载，或在支持动态分辨率时缩小窗口。'
  }
  if (level === 'stale') return '上次读数已超过 90 秒，点击「立即检测」查看当前情况。'
  if (level === 'idle') return '点击「立即检测」测量到当前设备的 TCP 建连耗时。'
  if (level === 'checking') return '正在测量到当前设备的 TCP 建连耗时。'
  if (ping.jitter >= 30) return '近期建连耗时波动较大，可暂停大文件传输后重测。'
  if (level === 'slow') return '本次建连较慢。若操作也有卡顿，可尝试更稳定的网络或「节省流量」画质。'
  if (ping.failures > 0) return '本次检测成功。图中的粉色叉号表示之前未成功的检测。'
  return '悬停查看采样时间与耗时。静止画面可能没有新帧。'
}

export function Health({ config, view, labels, actions }) {
  const { frame = {}, ping = {}, level, value = '' } = view
  const samples = ping.samples || []
  const numeric = value.endsWith(' ms')
  const size = frame.width && frame.height ? frame.width + ' × ' + frame.height : ''
  const scaling =
    frame.adaptiveEnabled && Number.isFinite(frame.viewportPercent) ? '自适应 ' + frame.viewportPercent + '% · ' : ''
  return (
    <div id="health" hidden={view.page !== 'health'} data-level={level}>
      <div className="net-card">
        <div className="net-line">
          <div className="net-title">
            TCPing<span id="net-route">{view.route}</span>
          </div>
          <button id="timing" onClick={actions.measure} disabled={level === 'checking'}>
            {level === 'checking' ? '检测中…' : '立即检测'}
          </button>
        </div>
        <div className="net-current" role="status">
          <strong id="net-ms">{numeric ? value.slice(0, -3) : value}</strong>
          <span id="net-unit" hidden={!numeric}>
            ms
          </span>
          <span id="net-level">{numeric || level === 'stale' ? view.label : ''}</span>
          <time id="net-time" title={ping.at ? new Date(ping.at).toLocaleString('zh-CN', { hour12: false }) : ''}>
            {view.clock}
          </time>
        </div>
        <svg
          id="net-graph"
          style={{ display: samples.length ? undefined : 'none' }}
          viewBox="0 0 324 64"
          preserveAspectRatio="none"
          role="img"
          aria-label="TCPing 趋势图"
        >
          <defs>
            <linearGradient id="net-fill" x2="0" y2="1">
              <stop stopColor="#98d7ff" stopOpacity=".35" />
              <stop offset="1" stopColor="#98d7ff" stopOpacity=".02" />
            </linearGradient>
          </defs>
          <path d="M29 8H320M29 32H320M29 56H320" stroke="#ffffff24" strokeDasharray="3 5" />
          <g id="net-data">
            <Chart samples={samples} />
          </g>
        </svg>
        <div className="net-line net-sub">
          <span id="net-samples">{samples.length ? '最近 ' + samples.length + ' 次检测' : '尚无检测记录'}</span>
          <span id="net-auto">{ping.auto ? '连接时每 30 秒检测' : '仅手动检测'}</span>
        </div>
        <div id="net-stats">
          <div>
            平均<b id="net-avg">{tcpDuration(ping.avg)}</b>
          </div>
          <div>
            峰值<b id="net-max">{tcpDuration(ping.max)}</b>
          </div>
          <div title="相邻两次成功检测之间耗时差的平均绝对值">
            抖动<b id="net-jitter">{tcpDuration(ping.jitter)}</b>
          </div>
          <div>
            失败<b id="net-failures">{samples.length && Number.isFinite(ping.failures) ? ping.failures + ' 次' : '—'}</b>
          </div>
        </div>
      </div>
      <p id="hint">{tcpAdvice(ping, level, frame, view.connection)}</p>
      <div id="metrics">
        <div className="net-line">
          <span id="net-device" title={config.host}>
            {config.host + (config.secondary ? ' · 第二显示器' : '')}
          </span>
          <span id="net-session">{(labels[view.connection] || '已断开') + ' · ' + view.time}</span>
        </div>
        <div className="net-detail">
          <span>显示模式</span>
          <span id="net-mode">{[config.mode, frame.codec, size].filter(Boolean).join(' · ')}</span>
        </div>
        <div className="net-detail">
          <span>画面估算</span>
          <span id="net-stream">{view.stream}</span>
        </div>
        <div className="net-detail">
          <span>本机渲染</span>
          <span id="net-render">
            {scaling + '排队 ' + tcpDuration(frame.queueMs) + ' · 绘制 ' + tcpDuration(frame.drawMs)}
          </span>
        </div>
        <div className="net-detail">
          <span>键盘</span>
          <span id="net-keys">{frame.keyboardLocked ? '沉浸模式已接管' : '系统可能保留部分组合键'}</span>
        </div>
      </div>
      <div className="net-actions">
        <label id="hud-label">
          <input id="hud-toggle" type="checkbox" checked={!!view.showHud} onChange={e => actions.setHud(e.target.checked)} />
          左下角显示实时状态
        </label>
        <button id="back" hidden={!!config.secondary} onClick={actions.disconnect}>结束并返回连接选项</button>
      </div>
      <p className="net-note">单独建连，含域名解析耗时。操作延迟还受编解码影响。</p>
    </div>
  )
}

export function createHealth({ api, config, notice, update }) {
  let showHud = false
  let ping = config.ping || {},
    pending = false
  let frame = {},
    status,
    since,
    visible = false
  function paint() {
    const now = Date.now()
    const { level, value, badge, label } = tcpReading(ping, pending, now)
    const backup = ping.backup ?? config.backup
    const route = backup ? '备用地址' : '主地址'
    const clock = ping.at ? tcpClock(ping.at) : ''
    const title = ['TCPing · ' + route, badge, label, clock, '点击查看连接详情'].filter(Boolean).join(' · ')
    const hud = showHud && !!frame.connected
    const patch = { level, badge, pingTitle: title, hud, showHud }
    if (!visible && !hud) return update(patch)
    const fps = Number.isFinite(frame.fps) ? Number(frame.fps.toFixed(1)) + ' FPS' : '— FPS'
    const rate = Number.isFinite(frame.mbps) ? frame.mbps.toFixed(2) + ' Mbps' : '— Mbps'
    const stream = fps + ' · ' + rate
    if (!visible) return update({ ...patch, stream })
    const seconds = Math.max(0, Math.floor((now - since) / 1000))
    const time = since
      ? [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
          .map((n) => String(n).padStart(2, '0'))
          .join(':')
      : '—'
    update({ ...patch, stream, time, value, label, route, clock, ping, frame, connection: status })
  }
  async function measure() {
    if (pending || ping.checking) return
    pending = true
    paint()
    try {
      const result = await api.time()
      if (result.error) notice(result.error)
      else if (result.ping) ping = result.ping
    } catch {
      notice('暂时无法检测连接，请稍后重试')
    } finally {
      pending = false
      paint()
    }
  }
  return {
    measure,
    setHud(value) {
      showHud = value
      paint()
    },
    ping(next) {
      ping = next
      paint()
    },
    render(snapshot, state, start, open) {
      frame = snapshot
      status = state
      since = start
      visible = open
      paint()
    }
  }
}
