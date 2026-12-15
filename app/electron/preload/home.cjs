// @ts-check
const { contextBridge, ipcRenderer } = require('electron')
/** @template T
 * @param {string} channel
 * @param {(value:T) => void} fn
 */
function subscribe(channel, fn) {
  /** @type {(event: Electron.IpcRendererEvent, value:T) => void} */
  const listener = (_, value) => fn(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}
/** @satisfies {import('../../../contracts/ipc.ts').DesktopApi} */
const api = {
  platform: process.platform,
  snapshot: () => ipcRenderer.invoke('snapshot'),
  refresh: () => ipcRenderer.invoke('refresh'),
  saveDevice: device => ipcRenderer.invoke('save-device', device),
  connect: device => ipcRenderer.invoke('connect', device),
  favorite: id => ipcRenderer.invoke('favorite', id),
  forgetPassword: id => ipcRenderer.invoke('forget-password', id),
  clearPasswords: () => ipcRenderer.invoke('clear-passwords'),
  forget: id => ipcRenderer.invoke('forget', id),
  settings: values => ipcRenderer.invoke('settings', values),
  focusViewer: id => ipcRenderer.invoke('focus-viewer', id),
  testPing: id => ipcRenderer.invoke('test-ping', id),
  wake: mac => ipcRenderer.invoke('wake', mac),
  checkUpdate: choose => ipcRenderer.invoke('check-update', choose),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  onDevices: fn => subscribe('devices', fn),
  onNotice: fn => subscribe('notice', fn)
}
contextBridge.exposeInMainWorld('desktop', api)
