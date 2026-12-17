// @ts-check
import { webUtils } from 'electron'
import { invoke, on } from './ipc.ts'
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
    save: patch => invoke('viewer-settings', patch),
    saveInput: prefs => invoke('viewer-input', prefs),
    setSmart: enabled => invoke('viewer-smart-keys', enabled),
    setMini: enabled => invoke('viewer-mini', enabled),
    exitFullscreen: () => invoke('viewer-exit-fullscreen'),
    switchSession: id => { void invoke('viewer-switch', id) },
    close: () => { void invoke('viewer-close') },
    onDraft: present => { void invoke('viewer-draft', present) },
    time: () => invoke('viewer-time'),
    files: request => invoke('viewer-files', request),
    filePath: file => webUtils.getPathForFile(file),
    clipboard: navigator.clipboard
  }
  return api
}

/** @param {import('../../../../contracts/viewer-ui.ts').ViewerConfig} config */
export function installViewer(config) {
  const platform = viewerPlatform(config)
  const { macHost, isMac } = platform
  const virtualDisplay = config.mode === 'ard' && config.virtualDisplay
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
    host, ...platform, command, view, fileCopy: !config.secondary && (isMac || config.mode === 'rdp'),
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
  on('preferences', (_, values, prefs) => {
    Object.assign(config, values)
    viewer.preferences(values, prefs)
  })
  on('notice', (_, message) => viewer.notice(message))
  on('sessions', (_, sessions) => viewer.sessions(sessions))
  on('ping', (_, ping) => viewer.ping(ping))
  on('file-target', (_, target) => viewer.target(target))
  on('file-drag-start', () => {
    // Cancel Finder's original move before releasing its mouse button.
    if (!view.blocked && !viewer.guarded()) {
      viewer.showDrag()
      viewer.notice('请在资源管理器的目标目录空白处或文件夹图标上松开')
      const current = overlay
      void command('combo', { codes:['Escape'] }).then(() => {
        // The engine releases pressed mouse buttons on overlay blur.
        if (current === overlay) current?.blur()
      })
    }
  })
  on('file-progress', (_, progress) => viewer.progress(progress))
  on('file-paste-state', (_, message) => viewer.pasteState(message))
  if (macHost) on('viewer-fullscreen', (_, active) => viewer.fullscreen(!!active))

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
      void invoke('viewer-status', { status: state.phase, detail: state.error })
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
      top: viewer.measure().top, bottom: 0,
      ...(virtualDisplay ? { resolution: config.resolution ?? 'auto' } : {})
    })
    geometry.layout()
  }
  geometry.layout()
  sync(state)
  const stopBridge = listen(sync, configure, () => {
    void invoke('viewer-display', 2).then(r => r.error && viewer.notice(r.error))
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
  on('viewer-ended', () => {
    clearTimeout(timeout)
    stopBridge()
    sync({ ...state, phase: 'disconnected', connected: false, blocked: true, error: null })
    viewer.input.showDraft()
  })
}
