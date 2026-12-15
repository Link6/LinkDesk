import { invoke } from './viewer/ipc.ts'
import { installViewer } from './viewer/controller.js'

if (process.isMainFrame) {
  window.addEventListener('DOMContentLoaded', async () => {
    const config = await invoke('viewer-init')
    if (!('error' in config)) installViewer(config)
  }, { once:true })
}
