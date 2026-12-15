import type { Device } from './device.ts'

export type FileDialogDetails = Pick<Device, 'name' | 'host' | 'mode' | 'username'> & {
  files: string[]
  bytes: number
  method: 'sftp' | 'shared'
  folder: string
  port: number
  directory: 'Downloads' | 'Desktop' | '.'
  cached: boolean
  canRemember: boolean
}

// The host remembers the chosen folder. The page only confirms the method.
export type FileDialogAnswer =
  | null
  | { method: 'shared' }
  | {
      method: 'sftp'
      username: string
      port: number
      directory: FileDialogDetails['directory']
      password: string
      remember: boolean
    }

export type FileDialogApi = {
  details: () => Promise<FileDialogDetails | null>
  choose: () => Promise<string | null>
  answer: (result: FileDialogAnswer) => void
}
