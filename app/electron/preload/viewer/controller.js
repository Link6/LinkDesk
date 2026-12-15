// @ts-check
import { ipcRenderer, webUtils } from 'electron'
import { mountViewer, viewerPlatform } from '../../../frontend/src/viewer/mountViewer.js'
import { bindInput } from './focus.js'
import { createLayout, slot } from './layout.js'
import { createBridge } from './bridge.ts'

// The isolated preload owns IPC, native window events and access to the
// engine's surface. The controls only receive operations and state.
function desktopApi(command) {
  /** @type {import('../../../../contracts/viewer-ui.ts').ViewerApi} */
  const api = {
    command,
    save: patch => ipcRenderer.invoke('viewer-settings', patch),
    saveInput: prefs => ipcRenderer.invoke('viewer-input', prefs),
    setSmart: enabled => ipcRenderer.invoke('viewer-smart-keys', enabled),
    setMini: enabled => ipcRenderer.invoke('viewer-mini', enabled),
    exitFullscreen: () => ipcRenderer.invoke('viewer-exit-fullscreen'),
    switchSession: id => { void ipcRenderer.invoke('viewer-switch', id) },
    close: () => { void ipcRenderer.invoke('viewer-close') },
    onDraft: present => { void ipcRenderer.invoke('viewer-draft', present) },
    time: () => ipcRenderer.invoke('viewer-time'),
    files: request => ipcRenderer.invoke('viewer-files', request),
    filePath: file => webUtils.getPathForFile(file),
    clipboard: navigator.clipboard
  }
  return api
}

/** @param {import('../../../../contracts/viewer-ui.ts').ViewerConfig} config */
export function installViewer(config) {
  const platform = viewerPlatform(config)
  const { macHost, isMac } = platform
  const host = document.createElement('div')
  host.id = 'desktop-tools'
  const root = host.attachShadow({ mode: 'open' })
  document.body.append(host)

  const { command, listen, ready } = createBridge(document)
  /** @type {import('../../../../contracts/viewer-ui.ts').ViewerSnapshot} */
  let state = { phase: 'connecting', connected: false, blocked: true }
  /** @type {HTMLElement | null} */
  let overlay = null
  /** @type {ReturnType<typeof createLayout>} */
  let geometry
  const view = {
    get live() { return state.connected },
    get blocked() { return !state.connected || !overlay || state.blocked },
    get overlay() { return overlay },
    get mini() { return viewer.mini },
    get clipboard() { return viewer.clipboard },
    get tools() { return viewer.tools },
    get input() { return viewer.input },
    get keyboard() { return viewer.keyboard }
  }
  const input = bindInput({
    host, ...platform, command, view,
    notice: text => viewer.notice(text),
    guarded: () => viewer.guarded(),
    toggleFull: () => viewer.toggleFull()
  })

  // Catch the very first press of a restore double-click in a guarded
  // mini window. No part of the gesture should reach the remote desktop.
  function guard(lock) {
    if (!overlay || overlay.inert === lock) return
    if (lock) {
      input.mapper.reset()
      viewer.keyboard.reset()
      overlay.blur()
      void command('release')
    }
    overlay.inert = lock
  }
  const viewer = mountViewer(root, config, desktopApi(command), {
    ...input, guard,
    surface: () => overlay,
    menuVisible: () => !!slot('menu'),
    layout: () => geometry?.layout()
  })
  geometry = createLayout({
    host, isMac, config, command, ready, observeSize: viewer.observeSize,
    current: () => ({ live: view.live, state, ...viewer.measure() })
  })
  ipcRenderer.on('preferences', (_, values, prefs) => {
    Object.assign(config, values)
    viewer.preferences(values, prefs)
  })
  ipcRenderer.on('notice', (_, message) => viewer.notice(message))
  ipcRenderer.on('sessions', (_, sessions) => viewer.sessions(sessions))
  ipcRenderer.on('ping', (_, ping) => viewer.ping(ping))
  ipcRenderer.on('file-target', (_, target) => viewer.target(target))
  ipcRenderer.on('file-progress', (_, progress) => viewer.progress(progress))
  if (macHost) ipcRenderer.on('viewer-fullscreen', (_, active) => viewer.fullscreen(!!active))

  let lastStatus
  /** @param {import('../../../../contracts/viewer-ui.ts').ViewerSnapshot} next */
  function sync(next) {
    const previous = state
    state = next
    geometry.trackPicture()
    overlay = slot('input')
    // A missing input surface pauses interaction without ending a session.
    viewer.render({ ...state, blocked: view.blocked })
    if (macHost || input.physical) input.syncRemoteFocus()
    // Keep Chromium's fullscreen lock from swallowing local keystrokes.
    if (input.physical && state.keyboardLocked && !previous.keyboardLocked) navigator.keyboard?.unlock()
    if (lastStatus !== state.phase + state.error) {
      lastStatus = state.phase + state.error
      void ipcRenderer.invoke('viewer-status', { status: state.phase, detail: state.error })
    }
    if (previous.connected && !state.connected && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
    }
    if (previous.adaptiveReduced !== state.adaptiveReduced) geometry.layout()
  }
  function configure() {
    const { keyMode, audio, quality, clipboard, autoStart } = config
    void command('configure', {
      keyMode, audio, quality, clipboard, autoStart: autoStart && !config.secondary,
      top: viewer.measure().top, bottom: 0
    })
    geometry.layout()
  }
  geometry.layout()
  sync(state)
  const stopBridge = listen(sync, configure, () => {
    void ipcRenderer.invoke('viewer-display', 2).then(r => r.error && viewer.notice(r.error))
  })
  const timeout = setTimeout(() => {
    if (!ready()) viewer.notice('内置会话未就绪，请重新连接')
  }, 9000)
  window.addEventListener('pagehide', () => {
    clearTimeout(timeout)
    stopBridge()
    geometry.dispose()
    viewer.dispose()
  }, { once: true })
  // A close confirmation can outlive the gateway. Keep local drafts and
  // already-started transfers visible but stop accepting engine updates.
  ipcRenderer.on('viewer-ended', () => {
    clearTimeout(timeout)
    stopBridge()
    sync({ ...state, phase: 'disconnected', connected: false, blocked: true, error: null })
    viewer.input.showDraft()
  })
}
