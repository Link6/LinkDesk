import type { DesktopApi, Ping, Snapshot } from '../../../contracts/ipc.ts'
import type { Settings } from '../../../contracts/settings.ts'

export function samplePing(): Ping {
  const at = Date.now()
  return {
    at, ms: 8, error: null, level: 'good', checking: false, backup: false, auto: false,
    samples: [{ at: at - 30000, ms: 10, error: null }, { at, ms: 8, error: null }],
    failures: 0, avg: 9, jitter: 2, min: 8, max: 10
  }
}

export const defaults: Settings = {
  scene: 'default', zoom: 'fit', glass: 'frosted', smartKeys: true, fullscreen: false, mini: false,
  clipboard: 'manual', quality: 'auto', keyMode: 'office', audio: true, autoStart: true
}

export function mockDesktop(): DesktopApi {
  const active = {
    id: 'studio', name: '工作室 Mac', host: 'studio.example',
    mode: 'ard', status: 'connected', ping: samplePing()
  } as const
  const state: Snapshot = {
    productName: 'LinkDesk', version: '预览', passwordStorage: false, problem: '',
    preferences: { smartKeys: true, autoStart: true, fullscreen: false, autoUpdate: false, autoPing: false },
    scenes: {
      default: defaults, office: { ...defaults, scene: 'office', quality: 'sharp' },
      coding: { ...defaults, scene: 'coding', keyMode: 'developer' },
      video: { ...defaults, scene: 'video', fullscreen: true },
      travel: { ...defaults, scene: 'travel', audio: false, quality: 'save' },
      watch: { ...defaults, scene: 'watch', mini: true, clipboard: 'off' }
    },
    devices: [{ id: 'demo', name: '模拟设备', host: 'demo.example', port: 5900 }],
    recent: [{
      id: 'office', name: '办公室电脑', host: 'office.example', port: 3389, username: 'demo',
      mode: 'rdp', favorite: true, ping: samplePing()
    }],
    sessions: [active], active
  }
  const listeners = new Set<(value: Snapshot) => void>()
  const notices = new Set<(message: string) => void>()
  const publish = () => listeners.forEach(fn => fn(structuredClone(state)))
  const open = async () => { location.assign('viewer.html' + location.search) }
  let nextId = 0
  return {
    platform: new URLSearchParams(location.search).get('platform') === 'darwin' ? 'darwin' : 'win32',
    snapshot: async () => structuredClone(state),
    onDevices(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    onNotice(fn) { notices.add(fn); return () => notices.delete(fn) },
    async refresh() {
      publish()
      notices.forEach(fn => fn('已刷新模拟设备列表'))
    },
    async saveDevice(request) {
      // Select profile fields explicitly. Preview never stores passwords or writes to disk.
      const { id = 'local-' + ++nextId, name, host, port, mode, username, options,
        backupHost, backupPort, autoBackup, wakeMac, manualAddress } = request
      const favorite = state.recent.find(item => item.id === id)?.favorite
      state.recent = state.recent.filter(item => item.id !== id)
      state.recent.unshift({ id, name, host, port, mode, username, options, favorite,
        backupHost, backupPort, autoBackup, wakeMac, manualAddress, lastSaved: Date.now() })
      publish()
      return { id, passwordSaved: false, message: '已保存到当前预览，刷新后重置' }
    },
    connect: open,
    focusViewer: open,
    async favorite(id) {
      const item = state.recent.find(device => device.id === id)
      if (item) item.favorite = !item.favorite
      publish()
    },
    async forget(id) { state.recent = state.recent.filter(item => item.id !== id); publish() },
    async forgetPassword() {},
    async clearPasswords() {},
    async settings(patch) { Object.assign(state.preferences, patch); publish() },
    async testPing(id) {
      const ping = samplePing()
      const item = [...state.sessions, ...state.recent].find(device => device.id === id)
      if (item) item.ping = ping
      publish()
      return { ping }
    },
    wake: async () => ({ message: '模拟唤醒完成' }),
    checkUpdate: async () => ({ message: '预览模式不检查更新' }),
    installUpdate: async () => ({ message: '预览模式不安装更新' })
  }
}
