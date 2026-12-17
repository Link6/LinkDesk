import { useLayoutEffect, useRef } from 'react'
import { ResolutionSelect } from '../components/ResolutionSelect.jsx'
import { Health } from './Health.jsx'

const labels = {
  connecting: '连接中',
  connected: '已连接',
  waiting: '等待连接',
  reconnecting: '重新连接',
  failed: '连接失败'
}

function TransferStatus({ view }) {
  if (view.progress == null) return view.fileState
  const percent = view.progress >= 1 ? 100 : Math.min(99, Math.round(view.progress * 100))
  return (
    <>
      <span className="transfer-summary">
        <span className="transfer-name" title={view.fileState}>{view.fileState}</span>
        <span className="transfer-percent">{view.unknownTotal ? '—' : percent + '%'}</span>
        <span className="transfer-speed" title="实时传输速度">{view.fileSpeed}</span>
      </span>
      <span className="transfer-details">
        <span className="transfer-size">已传 {view.fileSize}</span>
        <span className="transfer-eta">预计剩余 {view.fileEta}</span>
      </span>
    </>
  )
}

function ResolutionPanel({ view, actions, hidden }) {
  const { options = [], recommended, selection = 'auto' } = view.resolution || {}
  return (
    <div id="resolution-panel" hidden={hidden}>
      <label>
        虚拟屏尺寸
        <ResolutionSelect id="resolution-size" options={options} recommended={recommended} value={selection}
          disabled={view.blocked || !view.resolution || view.resolutionPending}
          onChange={event => actions.setResolution(event.target.value)} />
      </label>
      <p>尺寸以逻辑像素显示。{view.resolutionPixels && `当前画面 ${view.resolutionPixels} 像素。`}</p>
    </div>
  )
}

export function Panels({ config, view, actions }) {
  const { page } = view
  const sheet = useRef(null)
  const dismiss = useRef(null)
  useLayoutEffect(() => {
    if (!page) return
    sheet.current.scrollTop = 0
    dismiss.current.focus({ preventScroll: true })
  }, [page])

  const transferring = view.progress != null
  // The supplied AppleScript always reads LinkDesk-Windows.png and writes
  // LinkDesk-Mac.png. Keep these roles when both endpoints are Macs.
  const remoteMac = config.mode.startsWith('ard')
  const finderPaste = config.windows && remoteMac && !config.secondary
  const publishMac = config.platform === 'darwin' && !remoteMac
  const outgoing = publishMac ? 'LinkDesk-Mac.png' : 'LinkDesk-Windows.png'
  const incoming = publishMac ? 'LinkDesk-Windows.png' : 'LinkDesk-Mac.png'

  return (
    <>
      <section
        id="sheet"
        ref={sheet}
        hidden={!page}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          actions.dismiss()
        }}
      >
        <header>
          <span id="heading">{page === 'workspaces' ? '我的工作区' : page === 'resolution' ? '虚拟屏分辨率' : '会话工具'}</span>
          <button id="dismiss" ref={dismiss} onClick={actions.dismiss} aria-label="关闭工具">
            ✕
          </button>
        </header>
        <nav id="sections" hidden={page === 'workspaces' || page === 'resolution'}>
          <button data-page="picture" onClick={() => actions.selectPage('picture')} aria-pressed={page === 'picture'}>
            显示
          </button>
          <button data-page="share" onClick={() => actions.selectPage('share')} aria-pressed={page === 'share'}>
            传输
          </button>
          <button data-page="health" onClick={() => actions.selectPage('health')} aria-pressed={page === 'health'}>
            连接
          </button>
        </nav>
        {config.mode === 'ard' && config.virtualDisplay && <ResolutionPanel hidden={page !== 'resolution'} view={view} actions={actions} />}
        <div id="workspaces" hidden={page !== 'workspaces'}>
          <div id="list">
            {view.sessions.map((item) => (
              <button
                key={item.id}
                className="session"
                aria-pressed={item.id === config.id}
                onClick={() => actions.switchSession(item.id)}
              >
                {item.name}
                <span>{(item.id === config.id ? '当前 · ' : '') + (labels[item.status] || '已断开')}</span>
              </button>
            ))}
          </div>
          <div className="row">
            <button id="home" onClick={() => actions.switchSession(null)}>＋ 首页与新连接</button>
          </div>
        </div>
        <div id="picture" hidden={page !== 'picture'}>
          <label>
            显示比例
            <select id="zoom" value={view.zoom} onChange={e => actions.setZoom(e.target.value)}>
              <option value="fit">适应窗口</option>
              <option value="100">100%</option>
              <option value="125">125%</option>
              <option value="150">150%</option>
              <option value="200">200%</option>
            </select>
          </label>
          <label>
            悬浮栏背景
            <select id="glass" value={view.glass} onChange={e => actions.setGlass(e.target.value)}>
              <option value="clear">全透明</option>
              <option value="frosted">轻磨砂</option>
              <option value="contrast">高对比</option>
            </select>
          </label>
          <label>
            画质偏好
            <select id="quality" value={view.quality} onChange={e => actions.setQuality(e.target.value)}>
              <option value="auto">自动</option>
              <option value="sharp">文字清晰</option>
              <option value="smooth">流畅优先</option>
              <option value="save">节省流量</option>
            </select>
          </label>
          <label>
            远端声音
            <input id="sound" checked={!!view.audio} onChange={e => actions.setAudio(e.target.checked)} disabled={!view.canAudio} type="checkbox" />
          </label>
          <p>画质偏好会在下次连接时应用。分辨率、音频与双屏选项取决于连接模式，可在连接前关闭自动开始进行选择。</p>
          <div className="row">
            <button id="gateway" onClick={actions.more}>显示器与会话选项</button>
            <button id="release" onClick={actions.release}>释放按键</button>
          </div>
        </div>
        <div id="share" hidden={page !== 'share'}>
          <div id="file-card">
            {!config.secondary && (remoteMac || config.mode === 'rdp') && <>
              <button data-file="copyRemote" onClick={() => actions.transfer('copyRemote')}
                disabled={!view.connected || view.clipboardOff || transferring}>取回远端文件到本机剪贴板</button>
              <p>{'自动同步时，在远端按 ' + (config.platform === 'darwin' ? '⌘C' : 'Ctrl+C') +
                (remoteMac ? ' 或在访达右键选择复制' : '') +
                '，看到已复制提示后切到本机文件夹按 ' + (config.platform === 'darwin' ? '⌘V' : 'Ctrl+V') +
                '。请保持连接，系统请求文件时才下载。' + (remoteMac ? '若只有文件名，请保持选中，点上方按钮取回。LinkDesk 会用 ⌥⌘C 核对路径。' : '手动模式或右键复制后，点上方按钮取回。') +
                '无需 SFTP。'}</p>
            </>}
            <div className="row">
              <button data-file="send" onClick={() => actions.transfer('send')}>发送本机文件</button>
              <button data-file="paste" onClick={() => actions.transfer('paste')}
                disabled={view.clipboardOff || (finderPaste && (!view.connected || transferring))}>
                {finderPaste ? '粘贴到访达' : '发送本机剪贴板文件'}
              </button>
            </div>
            {finderPaste && <p>在 Windows 复制文件，单击远端访达目标文件夹的空白处，按 Ctrl+V 或点「粘贴到访达」。文件通过屏幕共享传输。</p>}
            <p id="file-target">{finderPaste ? '「发送本机文件」 · ' : ''}{view.fileTarget}</p>
          </div>
          <progress id="progress" max="1" hidden={!transferring} value={view.unknownTotal ? undefined : view.progress ?? 0}></progress>
          <p id="file-state" role="status">
            <TransferStatus view={view} />
          </p>
          <button data-file="cancel" onClick={() => actions.transfer('cancel')} id="cancel-transfer" hidden={!transferring}>
            取消传输
          </button>
          <button data-file="forget" onClick={() => actions.transfer('forget')} id="forget-transfer" hidden={!view.cached}>
            清除本次文件传输密码
          </button>
          <label>
            剪贴板
            <select id="clipboard" value={view.clipboard} onChange={e => actions.setClipboard(e.target.value)}>
              <option value="auto">自动同步</option>
              <option value="manual">手动传送</option>
              <option value="off">关闭</option>
            </select>
          </label>
          <div className="row">
            <button id="send-local" onClick={() => actions.transferText(true)} disabled={!view.connected || view.clipboardOff}>
              发送本机文字
            </button>
            <button id="read-remote" onClick={() => actions.transferText(false)} disabled={!view.connected || view.clipboardOff}>
              取回远端文字
            </button>
          </div>
          <p>从共享目录接收与交换图片需要两端已挂载的共享目录或同步目录。</p>
          <div className="row">
            <button data-file="folder" onClick={() => actions.transfer('folder')}>选择共享目录</button>
            <button data-file="receive" onClick={() => actions.transfer('receive')}>从共享目录接收</button>
          </div>
          <p id="folder">{view.folder || '尚未选择共享目录'}</p>
          <div className="row">
            <button data-file="imageOut" onClick={() => actions.transfer('imageOut')} disabled={view.clipboardOff}>
              发布剪贴板图片
            </button>
            <button data-file="imageIn" onClick={() => actions.transfer('imageIn')} disabled={view.clipboardOff}>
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
        <Health config={config} view={view} actions={actions} labels={labels} />
      </section>
      <div id="transfer-strip" hidden={!transferring || page === 'share'}>
        <div role="status"><TransferStatus view={view} /></div>
        <button onClick={() => actions.transfer('cancel')}>取消传输</button>
      </div>
      <button id="retry" onClick={actions.retry} hidden={!view.retry}>
        {view.retry}
      </button>
      <div id="health-hud" hidden={!view.hud} data-level={view.level}>
        <span id="hud-ping">{'TCP ' + view.badge}</span>
        <span id="hud-stream">{view.stream}</span>
      </div>
    </>
  )
}
