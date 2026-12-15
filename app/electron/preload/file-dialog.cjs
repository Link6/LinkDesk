// @ts-check
const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame) {
  /** @satisfies {import('../../../contracts/file-dialog.ts').FileDialogApi} */
  const api = {
    details: () => ipcRenderer.invoke('files:info'),
    choose: () => ipcRenderer.invoke('files:choose'),
    answer: result => ipcRenderer.send('files:answer', result)
  }
  contextBridge.exposeInMainWorld('fileDialog', api)
}
