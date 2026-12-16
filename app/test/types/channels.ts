import type { DialogInvoke, DialogSend, HomeInvoke, ViewerInvoke, ViewerListen } from '../../../contracts/channels.ts'
import type { Snapshot } from '../../../contracts/ipc.ts'

// Compile only. These errors must remain detectable without launching Electron.
declare const home: HomeInvoke
declare const viewer: ViewerInvoke
declare const listen: ViewerListen
declare const dialog: DialogInvoke
declare const answer: DialogSend
export const snapshot: Promise<Snapshot | {error: string}> = home('snapshot')
home('connect', { mode:'vnc', host:'example.invalid', port:5900 })
home('save-device', { mode:'rdp', host:'example.invalid', port:3389, username:'demo' })
// @ts-expect-error Only VNC allows an omitted username.
home('connect', { mode:'ard', host:'example.invalid', port:5900 })
viewer('viewer-status', { status:'connected' })
viewer('viewer-files', { type:'drop', files:['sample.txt'] })
viewer('viewer-files', { type:'paste', token:'selection' })
// @ts-expect-error Drag and drop always carries the list of files.
viewer('viewer-files', { type:'drop' })
// @ts-expect-error Only a paste request can reference a clipboard selection.
viewer('viewer-files', { type:'send', token:'selection' })
// @ts-expect-error A paste must not supply paths from the renderer.
viewer('viewer-files', { type:'paste', files:['sample.txt'] })
listen('preferences', (_, options) => void options.zoom)
answer('files:answer', { method:'shared' })
dialog('files:info')
// @ts-expect-error A home preload cannot command a viewer.
home('viewer-close')
// @ts-expect-error A connect request needs device data.
home('connect')
// @ts-expect-error No arguments are accepted when requesting a snapshot.
home('snapshot', true)
// @ts-expect-error Unknown state must not reach the session manager.
viewer('viewer-status', { status:'lost' })
// @ts-expect-error Keyboard mode is a closed set.
viewer('viewer-settings', { keyMode:'typo' })
// @ts-expect-error Progress is structured data.
listen('file-progress', (_, progress: string) => void progress)
// @ts-expect-error The host alone chooses the destination folder.
answer('files:answer', { method:'shared', folder:'invalid' })
// @ts-expect-error Responses are one-way messages.
dialog('files:answer')
