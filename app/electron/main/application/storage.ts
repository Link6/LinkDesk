import type { Device, Endpoint } from '../../../../contracts/device.ts'
import type { FileDialogDetails } from '../../../../contracts/file-dialog.ts'
import type { Preferences } from '../../../../contracts/settings.ts'
import type { ViewerApi } from '../../../../contracts/viewer-ui.ts'

// The main process stores more than it publishes to a home window. The
// passwordSaved indicator is derived from the vault and never persisted.
export type InputSettings = Parameters<ViewerApi['saveInput']>[0]
export type TransferSettings = Pick<FileDialogDetails, 'method'> &
  Partial<Pick<FileDialogDetails, 'folder' | 'port' | 'username' | 'directory'>> &
  { fingerprint?: string }

export type Profile = Omit<Device, 'passwordSaved'> & {
  input?: InputSettings
  transfer?: TransferSettings
}

export type State = { binary: string, recent: Profile[], preferences: Preferences }
export interface Store {
  readonly migrationWarning: string
  readonly value: State
  change(patch: (state: State) => Partial<State>): Promise<void>
  flush(): Promise<void>
}

export type Login = Endpoint & { id: string }
export type Ticket = { id: string, name: string, epoch: number, version: number }
export type PendingSave = Ticket & { bytes: Buffer }

export interface Vault {
  readonly available: boolean
  has(record: Login): boolean
  begin(record: Login): Ticket
  read(record: Login, ticket: Ticket): Promise<{ password: string, rotate: boolean }>
  seal(record: Login, password: string | undefined, ticket: Ticket): Promise<PendingSave>
  commit(pending: PendingSave, record: Login | undefined): Promise<boolean>
  prune(recent: Profile[]): Promise<void>
  forget(id: string): Promise<void>
  clear(): Promise<void>
  flush(): Promise<void>
}
