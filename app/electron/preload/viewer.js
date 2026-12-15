import { ipcRenderer } from 'electron'
import { installViewer } from './viewer/controller.js'

if (process.isMainFrame) {
  window.addEventListener('DOMContentLoaded', async () => {
    const config = await ipcRenderer.invoke('viewer-init')
    if (!config.error) installViewer(config)
  }, { once:true })
}
