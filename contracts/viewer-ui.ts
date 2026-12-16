import type { FileDialogDetails } from './file-dialog.ts'
import type { Failure, Ping } from './ipc.ts'
import type { Session, SessionStatus } from './session.ts'
import type { Settings } from './settings.ts'
import type { CommandArgs, ViewerState } from './viewer.ts'

type InputSettings = {
  mode: Settings['keyMode']
  quick: string[]
  bindings: { from: string; to: string[] }[]
  gestures: Record<'left' | 'right' | 'up' | 'down', string>
  gestureEnabled: boolean
}

export type TransferTarget = {
  cached: boolean
  folder?: string
  directory?: FileDialogDetails['directory']
  method?: FileDialogDetails['method'] | ''
}
export type TransferProgress = {
  name: string; index: number; count: number; bytes: number; total: number
  // bytes/total describe this item. null means the sender hasn't supplied the batch size.
  batchTotal?: number | null
}
export type FileRequest =
  | { type: 'drop'; files: string[]; point?: { x:number; y:number }; token?: never }
  | { type: 'paste'; point?: { x:number; y:number }; token?: string; files?: never }
  | { type: 'copyRemote'; token?: string; files?: never }
  | { type: 'dragOut'; token:string; files?:never }
  | { type: 'dragEnd'; token:string; point?:{x:number;y:number}; files?:never }
  | { type: 'send' | 'cancel' | 'forget' | 'folder' | 'receive' | 'imageIn' | 'imageOut'; files?: never; token?: never }

export type ViewerConfig = Settings & Pick<Session, 'id' | 'name' | 'host' | 'mode'> & Partial<SessionStatus> & {
  platform: string
  windows: boolean
  secondary?: boolean
  nativeFull?: boolean
  backup?: boolean
  sessions?: Session[]
  input?: Partial<InputSettings>
  transfer?: TransferTarget
  ping?: Ping
}

// The UI receives the engine's state and actions without the envelope IDs,
// transport, or event subscriptions used to deliver them.
export type ViewerSnapshot = Pick<ViewerState, 'connected' | 'phase' | 'blocked'> & Partial<ViewerState>
type Result = Partial<Failure>

export type ViewerApi = {
  command(...args: CommandArgs): Promise<{ ok: true; text?: string } | { ok: false; error: string }>
  save(patch: Partial<Settings>): Promise<Result>
  saveInput(prefs: InputSettings): Promise<Result>
  setSmart(enabled: boolean): Promise<Result>
  setMini(enabled: boolean): Promise<Result & { mini?: boolean; warning?: string }>
  exitFullscreen(): Promise<Result>
  switchSession(id: string | null): void
  close(): void
  onDraft(present: boolean): void
  time(): Promise<Result & { ping?: Ping }>
  files(request: FileRequest): Promise<Result & Partial<TransferTarget> & { message?: string }>
  filePath?(file: File): string
  clipboard?: Pick<Clipboard, 'readText' | 'writeText'>
}
