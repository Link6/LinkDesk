import { createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { Panels } from './Panels.jsx'
import viewerLogo from '../../assets/brand.svg'
import viewerCSS from '../../styles/viewer/chrome.css'
import keyboardCSS from '../../styles/viewer/keyboard.css'
import panelsCSS from '../../styles/viewer/panels.css'
import healthCSS from '../../styles/viewer/health.css'
import inputToolsStyle from '../../styles/viewer/input-panel.css'

// Window caption and remote controls live in the isolated viewer shadow root.
// The caption alone takes up space. The toolbar is drawn over the framebuffer.
const signal = (
  <svg aria-hidden="true" viewBox="0 0 16 16">
    <path d="M1 11h2.5v4H1zM5 8h2.5v7H5zM9 5h2.5v10H9zM13 1h2.5v14H13z" />
  </svg>
)

function Toolbar({ config, supportsMapping, view, actions, refs }) {
  const badgeProps = {
    onClick: () => actions.show('health'),
    title: view.pingTitle,
    'aria-label': view.pingTitle,
    'aria-expanded': view.page === 'health',
    'aria-busy': view.level === 'checking',
    'data-level': view.level
  }
  return (
    <>
      <div id="caption" ref={refs.caption} hidden={!view.caption}>
        <div id="caption-row">
          <img alt="" src={viewerLogo} />
          <b>LinkDesk</b>
          <div id="identity" onDoubleClick={view.mini ? actions.toggleMini : undefined} title={config.name + ' · ' + config.host}>
            <i className={view.live ? 'live' : ''} />
            <span id="name">{config.name}</span>
            <span id="display" hidden={!config.secondary}>
              显示器 2
            </span>
            <span id="state">{view.status}</span>
          </div>
          <button id="ping" aria-controls="health" {...badgeProps}>
            {signal}
            <span>TCPing</span>
            <strong>{view.badge}</strong>
          </button>
        </div>
      </div>
      <div
        id="bar"
        ref={refs.bar}
        hidden={!view.bar}
        onMouseLeave={actions.hideLater}
        onMouseDown={(event) => {
          if (event.target instanceof Element && event.target.closest('button')) event.preventDefault()
        }}
        role="toolbar"
        aria-label="远程会话"
      >
        <button id="tabs" onClick={() => actions.show('workspaces')} title="切换设备或回到首页">
          <svg viewBox="0 0 24 24">
            <rect x="3" y="3" width="18" height="18" rx="4" />
            <path d="M10 3v18m0-10h11" />
          </svg>
          <span>工作区</span>
        </button>
        <span className="divider"></span>
        <button
          id="smart"
          onClick={actions.toggleSmart}
          hidden={!supportsMapping}
          aria-pressed={view.smart}
          title={view.smartTitle || '左 Ctrl 常用快捷键自动转换；右 Ctrl 保留原样'}
        >
          <svg viewBox="0 0 24 24">
            <path d="M9 9V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3Z" />
          </svg>
          <span>{view.smartLabel || (view.smart ? 'Ctrl → ⌘' : '原生 Ctrl')}</span>
        </button>
        <button
          id="input-tools"
          aria-controls="input-panel"
          aria-expanded={!!view.inputOpen}
          disabled={view.blocked}
          onClick={actions.toggleInput}
          title="快捷操作、中文输入、键位与手势"
        >
          <svg viewBox="0 0 24 24">
            <path d="M4 6V4h16v2m-8-2v16m-4 0h8" />
          </svg>
          <span>输入</span>
        </button>
        <button id="keyboard" onClick={() => actions.showKeyboard(!view.keyboard)} aria-pressed={view.keyboard} disabled={view.blocked} title="屏幕键盘" aria-controls="keys">
          <svg viewBox="0 0 24 24">
            <rect x="2" y="5" width="20" height="14" rx="3" />
            <path d="M6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15h8" />
          </svg>
          <span>键盘</span>
        </button>
        <span className="divider"></span>
        <button id="fit" onClick={actions.toggleFit} aria-pressed={view.fit} disabled={!view.live || view.keyboard} title="在适应窗口与原始尺寸之间切换">
          <svg viewBox="0 0 24 24">
            <rect x="2" y="4" width="20" height="16" rx="3" />
            <path d="M7 9h3v3M7 9l3 3m7 3h-3v-3m3 3-3-3" />
          </svg>
          <span>{view.fit ? '适应窗口' : view.zoom + '%'}</span>
        </button>
        {config.mode === 'ard' && config.virtualDisplay && (
          <button id="resolution" onClick={() => actions.show('resolution')} disabled={!view.live}
            aria-label="虚拟屏分辨率" aria-controls="resolution-panel" aria-expanded={view.page === 'resolution'}
            title="虚拟屏分辨率">
            <svg viewBox="0 0 24 24">
              <rect x="3" y="4" width="18" height="13" rx="2" />
              <path d="M8 21h8m-4-4v4M7 8h3m-3 0v3m10 2h-3m3 0v-3" />
            </svg>
            <span>分辨率</span>
          </button>
        )}
        <button id="full" onClick={actions.toggleFull} title={view.fullTitle} disabled={!view.live && !view.full} aria-pressed={view.full}>
          <svg viewBox="0 0 24 24">
            <path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5" />
          </svg>
          <span>{view.full ? '退出全屏' : '全屏'}</span>
        </button>
        <button
          hidden={!view.mini}
          id="mini-lock"
          onClick={actions.toggleLock}
          aria-pressed={view.locked}
          title={view.locked ? '关闭防误触，允许在小窗中操作远端' : '开启防误触，暂停小窗键鼠输入'}
        >
          <svg viewBox="0 0 24 24">
            <rect x="4" y="10" width="16" height="11" rx="3" />
            <path d="M7 10V7a5 5 0 0 1 10 0v3m-5 4v3" />
          </svg>
          <span>{view.locked ? '防误触' : '可操作'}</span>
        </button>
        <button id="mini" onClick={actions.toggleMini} disabled={view.full} title={view.mini ? '还原到普通窗口' : '迷你置顶窗口'}>
          <svg viewBox="0 0 24 24">
            <rect x="2" y="4" width="20" height="16" rx="3" />
            <rect x="12" y="11" width="7" height="6" rx="1" fill="currentColor" stroke="none" />
          </svg>
          <span>{view.mini ? '还原' : '迷你'}</span>
        </button>
        <span className="divider"></span>
        <button id="ping-bar" aria-controls="health" {...badgeProps}>
          {signal}
          <strong>{view.badge}</strong>
        </button>
        <button id="send-files" onClick={() => actions.transfer('send')} disabled={!view.connected} title="发送文件 · 选择本机文件" aria-label="发送文件">
          <svg viewBox="0 0 24 24">
            <path d="M12 16V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5" />
          </svg>
          <span>发文件</span>
        </button>
        <button id="tools" onClick={actions.toggleTools} title="显示、文件、剪贴板与连接信息">
          <svg viewBox="0 0 24 24">
            <rect x="3" y="3" width="7" height="7" rx="2" />
            <rect x="14" y="3" width="7" height="7" rx="2" />
            <rect x="3" y="14" width="7" height="7" rx="2" />
            <path d="M14 17.5h7m-3.5-3.5v7" />
          </svg>
          <span>工具</span>
        </button>
        <button id="more" onClick={actions.more} disabled={!view.live} aria-label="更多" title="更多 · 剪贴板、显示器、声音和会话信息">
          <svg viewBox="0 0 24 24">
            <path d="M4 6h5m4 0h7M4 12h9m4 0h3M4 18h3m4 0h9" />
            <circle cx="11" cy="6" r="2" />
            <circle cx="15" cy="12" r="2" />
            <circle cx="9" cy="18" r="2" />
          </svg>
        </button>
        <button
          id="disconnect"
          onClick={actions.closeWindow}
          aria-label={config.secondary ? '关闭副屏' : '断开'}
          title={config.secondary ? '仅关闭第二显示器' : '断开并关闭窗口'}
        >
          <svg viewBox="0 0 24 24">
            <path d="M12 2v10M6.2 5.8A9 9 0 1 0 17.8 5.8" />
          </svg>
        </button>
        <button id="collapse" onClick={() => actions.showBar(false)} aria-label="收起工具栏" title="收起工具栏">
          <svg viewBox="0 0 24 24">
            <path d="m6 15 6-6 6 6" />
          </svg>
        </button>
      </div>
      <button hidden={view.bar} id="handle" onClick={() => actions.showBar(true)} aria-label="展开工具栏" title="展开工具栏">
        <span>工具栏</span>
        <svg viewBox="0 0 24 24">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      <div id="mini-cover" onDoubleClick={view.cover ? actions.toggleMini : undefined} hidden={!view.cover} title="防误触已开启，双击画面还原"></div>
      <div id="keys" ref={refs.keys} hidden={!view.keyboard}></div>
      <div hidden={!view.notice} id="toast" role="status">
        {view.notice}
      </div>
    </>
  )
}

// The remote surface and its input handlers live outside React. Commit changes
// before the controller reads caption/keyboard dimensions or restores focus.
export function mountChrome(root, config, supportsMapping, actions) {
  const renderer = createRoot(root)
  /** @type {Record<'caption' | 'bar' | 'keys', import('react').RefObject<HTMLDivElement>>} */
  const refs = { caption: createRef(), bar: createRef(), keys: createRef() }
  const styles = viewerCSS + keyboardCSS + panelsCSS + healthCSS
  let view = {
    bar: true, keyboard: false, blocked: true, badge: '— ms', fit: config.zoom === 'fit',
    zoom: config.zoom, quality: config.quality, glass: config.glass, clipboard: config.clipboard
  }
  function update(patch) {
    if (!Object.keys(patch).some((key) => !Object.is(view[key], patch[key]))) return
    view = { ...view, ...patch }
    flushSync(() =>
      renderer.render(
        <>
          <style>{styles}</style>
          <Toolbar refs={refs} config={config} supportsMapping={supportsMapping} view={view} actions={actions} />
          <Panels config={config} view={view} actions={actions} />
          <style>{inputToolsStyle}</style>
          <div id="input-held" hidden />
          <section id="input-panel" hidden={!view.inputOpen} aria-label="输入工具" />
        </>
      )
    )
  }
  update({ sessions: config.sessions || [] })
  return {
    update,
    keys: refs.keys.current,
    barInUse: () => refs.bar.current.matches(':hover, :focus-within'),
    observeSize(observer) {
      observer.observe(refs.keys.current)
      observer.observe(refs.caption.current)
    },
    // The floating toolbar never takes space away from the remote picture.
    measure() {
      return {
        top: refs.caption.current.offsetHeight,
        bottom: view.keyboard ? refs.keys.current.offsetHeight + 20 : 0,
        barVisible: view.bar, zoom: view.zoom, fit: view.fit
      }
    },
    dispose: () => renderer.unmount()
  }
}
