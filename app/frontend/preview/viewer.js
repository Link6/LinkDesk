import { mountViewer } from '../src/viewer/mountViewer.js'
import { mockDesktop, samplePing } from './desktop.ts'

async function preview() {
  const desktop = mockDesktop()
  const snapshot = await desktop.snapshot()
  if ('error' in snapshot) throw Error(snapshot.error)
  const host = document.getElementById('desktop-tools')
  const root = host.attachShadow({ mode: 'open' })
  for (const link of document.links) link.search = location.search
  /** @type {import('../../../contracts/viewer-ui.ts').ViewerConfig} */
  const config = {
    ...snapshot.scenes.default, glass: 'frosted', clipboard: 'manual',
    ...snapshot.active, sessions: snapshot.sessions,
    platform: desktop.platform, windows: desktop.platform === 'win32'
  }
  /** @type {import('../../../contracts/viewer-ui.ts').ViewerSnapshot} */
  const frame = {
    connected: true, blocked: false, phase: 'connected', status: 'connected',
    width: 1920, height: 1080, fps: 30, mbps: 3.6, canAudio: true, audio: true
  }
  const home = () => location.assign('/' + location.search)
  let clipboard = '模拟剪贴板'
  /** @type {import('../../../contracts/viewer-ui.ts').ViewerApi} */
  const api = {
    async command(...args) {
      const [action, value] = args
      if (action === 'audio') {
        frame.audio = value.enabled
        viewer.render(frame)
      } else if (action === 'fullscreen') viewer.fullscreen(true)
      else if (action === 'disconnect') home()
      else if (action === 'copyText') return { ok: true, text: clipboard }
      else if (action === 'sendText') clipboard = value.text
      else if (action === 'menu') viewer.notice('模拟会话没有连接网关')
      return { ok: true }
    },
    async save(patch) {
      Object.assign(config, patch)
      viewer.preferences(config)
      return {}
    },
    async saveInput(input) {
      config.keyMode = input.mode
      config.smartKeys = input.mode !== 'native'
      viewer.preferences(config, input)
      return {}
    },
    setSmart: enabled => api.save({ smartKeys: enabled, keyMode: enabled ? 'office' : 'native' }),
    setMini: async mini => ({ mini }),
    async exitFullscreen() { viewer.fullscreen(false); return {} },
    switchSession(id) { if (id === null) home() },
    close: home,
    onDraft() {},
    time: async () => ({ ping: samplePing() }),
    files: async () => ({ message: '模拟完成，未传输文件' }),
    clipboard: {
      readText: async () => clipboard,
      writeText: async text => { clipboard = text }
    }
  }
  const viewer = mountViewer(root, config, api)
  viewer.render(frame)
  // A cached document resumes with its existing controls on browser Back.
  window.addEventListener('pagehide', event => {
    if (!event.persisted) viewer.dispose()
  })
}
void preview()
