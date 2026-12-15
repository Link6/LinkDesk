import { useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Icons } from '../components/Artwork.jsx'
import { Empty } from '../components/Empty.jsx'
import { closeDialog } from '../components/dialog.js'
import { DeviceRow } from '../features/devices/DeviceRow.jsx'
import { Editor } from '../features/devices/Editor.jsx'
import { labels } from '../features/devices/labels.js'
import { Guide } from '../features/help/Guide.jsx'
import { Preferences } from '../features/preferences/Preferences.jsx'
import { Session } from '../features/sessions/Session.jsx'
import { Diagnostics } from '../features/sessions/Diagnostics.jsx'
import { useHostKey } from '../hooks/useHostKey.ts'
import { useHomeShortcuts } from '../hooks/useHomeShortcuts.js'
import { useReadings } from '../hooks/useReadings.js'
import { useHomeState } from '../hooks/useHomeState.js'
import { DesktopContext, useDesktop } from '../hooks/useDesktop.js'
import { address, currentAddress, parseAddress } from '../services/address.js'
import { createDesktopClient, errorMessage } from '../services/client.ts'

/** @param {{ api: import('../../../../contracts/ipc.ts').DesktopApi }} props */
export function Home({ api }) {
  const key = useHostKey(api)
  const desktop = useMemo(() => createDesktopClient(api), [api])
  return (
    <DesktopContext.Provider value={desktop}>
      <HomePage key={key} />
    </DesktopContext.Provider>
  )
}

function HomePage() {
  const { ariaKey, focusSession, macHost } = useDesktop()
  const home = useRef(null)
  const { state, notice, message, reload, refresh, refreshing } = useHomeState(home)
  const [tab, setTab] = useState('near')
  const [search, setSearch] = useState('')
  const [editor, setEditor] = useState({ key: 0, device: {} })
  const [confirmation, setConfirmation] = useState(null)
  const confirmationDialog = useRef(null)
  const editorDialog = useRef(null)
  const guide = useRef(null)
  const preferences = useRef(null)
  const quickHost = useRef(null)
  const readings = useReadings(state, notice)

  function confirm(title, description, action, apply) {
    flushSync(() => setConfirmation({ title, description, action, apply }))
    confirmationDialog.current.showModal()
  }
  function choose(id) {
    flushSync(() => {
      setTab(id)
      setSearch('')
    })
  }
  function edit(device) {
    if (!state.scenes) return notice('正在载入连接设置，请稍后再试。')
    const session = state.sessions.find((item) => item.id === device.id)
    if (session) return focusSession(session.id, notice)
    flushSync(() => setEditor((previous) => ({ key: previous.key + 1, device })))
    const dialog = editorDialog.current
    dialog.showModal()
    const needsUser = !device.username && device.mode !== 'vnc'
    dialog.querySelector(!device.host ? '#host' : needsUser ? '#username' : '#password').focus()
  }
  function openAddress(event) {
    event.preventDefault()
    const input = quickHost.current
    try {
      edit(parseAddress(input.value.trim(), state))
    } catch (error) {
      input.setCustomValidity(errorMessage(error))
      input.reportValidity()
    }
  }
  function showSavedDevice(result, device, typed) {
    const id = result.id || device.id
    const favorite = state.recent.some((item) => item.id === id && item.favorite)
    choose(tab === 'favorites' && favorite ? 'favorites' : 'recent')
    const entry = [...home.current.querySelectorAll('#list .device')].find((row) => row.dataset.device === id)
    if (entry) {
      const row = entry.querySelector('.row')
      if (row instanceof HTMLElement) row.focus({ preventScroll: true })
      entry.scrollIntoView({ block: 'nearest' })
    }
    const detail =
      device.savePassword && result.passwordSaved
        ? '。密码已加密保存，尚未验证'
        : typed
          ? '。本次输入的密码未保存'
          : device.confirmPasswordReset
            ? '。旧密码已清除'
            : ''
    notice(result.message || '设备已保存，未连接' + detail)
  }

  useHomeShortcuts(home, state.sessions, notice)

  const recent = state.recent.map((item) => currentAddress(item, state))
  const groups = { near: state.devices, recent, favorites: recent.filter((device) => device.favorite) }
  const nearby = tab === 'near'
  const filter = search.trim().toLowerCase()
  const items = groups[tab].filter((device) => {
    const alias = nearby && filter ? state.recent.find((item) => item.id === device.id)?.name : ''
    return [device.name, alias, address(device), device.backupHost].join(' ').toLowerCase().includes(filter)
  })
  const nearStatus = state.devices.length
    ? '发现 ' + state.devices.length + ' 台屏幕共享设备，正在持续查找'
    : '正在查找局域网内的屏幕共享设备'
  const status = nearby
    ? state.problem || nearStatus
    : tab === 'recent'
      ? '按最近保存或打开的时间排序，包含尚未连接的设备'
      : '已标星的常用设备'

  return (
    <div ref={home} style={{ display: 'contents' }}>
      <Icons />
      <header id="window-titlebar">
        <div className="brand">
          <img src="assets/brand.svg" width="30" height="30" alt="" draggable="false" />
          LinkDesk
        </div>
        <h1>快速连接</h1>
      </header>
      <aside>
        <nav aria-label="设备列表">
          {Object.entries({ near: 'devices', recent: 'clock', favorites: 'star' }).map(([id, icon]) => (
            <button key={id} id={id} aria-pressed={tab === id} onClick={() => choose(id)}>
              <svg className="icon">
                <use href={'#' + icon} />
              </svg>
              {labels[id]}
              <span className="count">{groups[id].length || ''}</span>
            </button>
          ))}
        </nav>
        <div className="utility">
          <button id="settings" onClick={() => preferences.current.open()}>
            <svg className="icon">
              <use href="#gear" />
            </svg>
            连接设置
          </button>
          <button id="help" onClick={() => guide.current.showModal()}>
            <svg className="icon">
              <use href="#question" />
            </svg>
            使用帮助
          </button>
          <div id="version">{state.version && state.productName + ' v' + state.version}</div>
        </div>
      </aside>
      <main>
        <div className="workspace">
          <form id="quick" onSubmit={openAddress} aria-label="快速连接">
            <svg className="icon">
              <use href="#screen" />
            </svg>
            <input
              id="quick-host"
              ref={quickHost}
              aria-keyshortcuts={ariaKey + '+L'}
              onInput={(event) => event.currentTarget.setCustomValidity('')}
              aria-label="远程设备地址"
              placeholder="输入 IP 地址或主机名，可带端口"
              spellCheck="false"
              autoComplete="off"
              autoFocus
            />
            <button
              type="button"
              id="manual"
              onClick={() => edit({})}
              className="link"
              title="手动配置"
              aria-label="手动配置"
            >
              <svg className="icon">
                <use href="#tune" />
              </svg>
              <span>手动配置</span>
            </button>
            <button className="primary">
              连接
              <svg className="icon">
                <use href="#arrow" />
              </svg>
            </button>
          </form>
          <section id="active" aria-labelledby="active-title" hidden={!state.sessions.length}>
            <header>
              <h2 id="active-title">会话工作区</h2>
              <button className="link" id="diagnose" onClick={readings.open}>
                <svg className="icon">
                  <use href="#tune" />
                </svg>
                连接详情
              </button>
            </header>
            <div id="sessions" aria-label="切换远程窗口">
              {state.sessions.map((session, index) => (
                <Session key={session.id} session={session} index={index} readings={readings} notice={notice} />
              ))}
            </div>
          </section>
          <div className="list-heading">
            <h2 id="list-title">{labels[tab]}</h2>
            <label className="search">
              <svg className="icon">
                <use href="#glass" />
              </svg>
              <input
                type="search"
                id="search"
                aria-keyshortcuts={ariaKey + '+F'}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                aria-label="筛选设备"
                placeholder="搜索名称或地址"
                autoComplete="off"
                spellCheck="false"
              />
            </label>
            <button
              className="icon-button"
              id="refresh"
              hidden={!nearby}
              disabled={refreshing}
              aria-busy={refreshing || undefined}
              onClick={refresh}
              title="重新查找"
              aria-label="重新查找"
            >
              <svg className="icon">
                <use href="#reload" />
              </svg>
            </button>
          </div>
          <p id="status" role="status" className={nearby ? (state.problem ? 'warning' : 'near') : ''}>
            {status}
          </p>
          <section id="list" aria-labelledby="list-title">
            {items.map((item) => (
              <DeviceRow key={item.id} {...{ item, nearby, state, readings, notice, edit, confirm }} />
            ))}
          </section>
          <Empty
            hidden={!!items.length}
            filtered={!!filter}
            tab={tab}
            choose={choose}
            macHost={macHost}
            showGuide={() => guide.current.showModal()}
          />
        </div>
      </main>
      <Editor
        key={editor.key}
        ref={editorDialog}
        confirmationDialog={confirmationDialog}
        quickHost={quickHost}
        selected={editor.device}
        state={state}
        confirmRemoval={confirm}
        reload={reload}
        showSavedDevice={showSavedDevice}
      />
      <Preferences ref={preferences} state={state} confirm={confirm} reload={reload} />
      <Diagnostics state={state} readings={readings} />
      <Guide ref={guide} />
      <dialog ref={confirmationDialog} id="confirmation" aria-labelledby="confirm-title">
        <h2 id="confirm-title">{confirmation?.title}</h2>
        <p id="confirm-description">{confirmation?.description}</p>
        <footer>
          <button className="close" onClick={closeDialog}>
            取消
          </button>
          <button
            id="confirm-forget"
            className="danger"
            onClick={(event) => {
              closeDialog(event)
              confirmation?.apply()
            }}
          >
            {confirmation?.action}
          </button>
        </footer>
      </dialog>
      <div id="notice" role="status" hidden={!message}>
        {message}
      </div>
    </div>
  )
}
