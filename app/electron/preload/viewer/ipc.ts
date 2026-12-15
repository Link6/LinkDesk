import { ipcRenderer } from 'electron'
import type { ViewerInvoke, ViewerListen } from '../../../../contracts/channels.ts'

export const invoke: ViewerInvoke = ipcRenderer.invoke.bind(ipcRenderer)
export const on: ViewerListen = ipcRenderer.on.bind(ipcRenderer)
