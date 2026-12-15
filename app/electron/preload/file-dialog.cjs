// @ts-check
const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame) {
  /** @type {import('../../../contracts/channels.ts').DialogInvoke} */
  const invoke = ipcRenderer.invoke.bind(ipcRenderer)
  /** @type {import('../../../contracts/channels.ts').DialogSend} */
  const send = ipcRenderer.send.bind(ipcRenderer)
  /** @satisfies {import('../../../contracts/file-dialog.ts').FileDialogApi} */
  const api = {
    details: () => invoke('files:info'),
    choose: () => invoke('files:choose'),
    answer: result => send('files:answer', result)
  }
  contextBridge.exposeInMainWorld('fileDialog', api)
}
