const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('fileDialog', {
    details: () => ipcRenderer.invoke('files:info'),
    choose: () => ipcRenderer.invoke('files:choose'),
    answer: result => ipcRenderer.send('files:answer', result)
  })
}
