import { uploadFiles } from '../../electron/main/files/sftp.cjs'
import { readClipboardFiles } from '../../electron/main/files/clipboard-files.cjs'

// Compile only. Keep the SFTP and clipboard boundaries typed in both directions.
declare const clipboard: Electron.Clipboard
declare const request: Parameters<typeof uploadFiles>[0]
export const paths: Promise<string[]> = readClipboardFiles(clipboard, 'darwin')
export const upload: Promise<{ names: string[] }> = uploadFiles(request)
// @ts-expect-error A copied filename is not an Electron clipboard.
readClipboardFiles('/tmp/example.txt')
// @ts-expect-error A copied file list holds only paths.
uploadFiles({ ...request, files:[42] })
// @ts-expect-error User confirmation must explicitly resolve to a boolean.
uploadFiles({ ...request, confirmHost:async () => {} })
// @ts-expect-error Only destinations offered in the file dialog are supported.
uploadFiles({ ...request, directory:'elsewhere' })
