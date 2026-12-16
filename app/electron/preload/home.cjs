// @ts-check
const { contextBridge, ipcRenderer } = require('electron')
/** @import { HomeEvents, HomeInvoke } from '../../../contracts/channels.ts' */
/** @type {HomeInvoke} */
const invoke = ipcRenderer.invoke.bind(ipcRenderer)
/** @template {keyof HomeEvents} K
 * @param {K} channel
 * @param {(value:HomeEvents[K]) => void} fn
 */
function subscribe(channel, fn) {
  /** @type {(event: Electron.IpcRendererEvent, value:HomeEvents[K]) => void} */
  const listener = (_, value) => fn(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}
/** @satisfies {import('../../../contracts/ipc.ts').DesktopApi} */
const api = {
  platform: process.platform,
  snapshot: () => invoke('snapshot'),
  refresh: () => invoke('refresh'),
  saveDevice: device => invoke('save-device', device),
  connect: device => invoke('connect', device),
  favorite: id => invoke('favorite', id),
  forgetPassword: id => invoke('forget-password', id),
  clearPasswords: () => invoke('clear-passwords'),
  forget: id => invoke('forget', id),
  settings: values => invoke('settings', values),
  focusViewer: id => invoke('focus-viewer', id),
  testPing: id => invoke('test-ping', id),
  wake: mac => invoke('wake', mac),
  checkUpdate: source => invoke('check-update', source),
  installUpdate: () => invoke('install-update'),
  onUpdate: fn => subscribe('update', fn),
  onDevices: fn => subscribe('devices', fn),
  onNotice: fn => subscribe('notice', fn)
}
contextBridge.exposeInMainWorld('desktop', api)
