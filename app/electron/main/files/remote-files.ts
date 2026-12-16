import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { component, download, finderItem, withCopy, type OpenCopy } from './apple-copy.ts'
import type { TransferProgress } from '../../../../contracts/viewer-ui.ts'

export type Selection = {
  current(): boolean
  urls(): string[] | null
  descriptors(): Buffer | null
  readFile(index:number, offset:number, count:number): Promise<Buffer | null>
}
export type FileClipboard = {
  clipboardFiles(since:number): Promise<Selection | null>
  finderSelection(since:number): Promise<Selection | null>
  clipboardVersion(): number
  writeClipboardFiles(version:number, files:string[]): boolean
}
type Progress = (data:TransferProgress) => void
const invalid = () => Error('远端文件列表无效或不完整。')
const changed = () => Error('剪贴板内容已更改，已停止接收。')
const failed = () => Error('无法读取远端文件，请检查连接和文件传输权限。')
// We do not negotiate CB_HUGE_FILE_SUPPORT_ENABLED. Bound the entire
// selection as well, since a copy starts downloading before the local paste.
const limit = 0x7fffffff
const tooLarge = () => Error('剪贴板文件合计须小于 2 GiB，请分批复制。')

// MS-RDPECLIP 2.2.5.2.3.1. Validate every name before opening any file.
// Keep the descriptor index even for directories, which occupy a slot.
export function descriptors(data:Buffer) {
  const count = data.length >= 4 ? data.readUInt32LE() : 0
  if (count > 7000) throw Error('文件数量过多，请分批复制。')
  if (!count || data.length !== 4 + count * 592) throw invalid()
  const names = new Set<string>()
  const decoder = new TextDecoder('utf-16le', { fatal:true })
  return Array.from({length:count}, (_,index) => {
    const item = data.subarray(4 + index*592, 4 + (index+1)*592)
    const flags = item.readUInt32LE()
    const attributes = flags & 4 ? item.readUInt32LE(36) : 0
    if (attributes & 0x440) throw invalid() // reparse point or device
    const dir = !!(attributes & 16)
    let end = 72
    while (end < item.length && item.readUInt16LE(end)) end += 2
    if (end === item.length) throw invalid()
    const parts = decoder.decode(item.subarray(72,end)).split('\\').map(component)
    const name = parts.join(path.sep)
    const key = name.normalize().toLowerCase()
    if (names.has(key)) throw invalid()
    names.add(key)
    const size = dir ? 0 : flags & 64 ? item.readUInt32LE(64)*2**32 + item.readUInt32LE(68) : null
    return { name, dir, index, size }
  })
}

type Job = { selection:Selection, signal:AbortSignal, progress:Progress, check:()=>void, folder:string }

async function receiveRdp({selection,signal,progress,check,folder}:Job, data:Buffer) {
  const list = descriptors(data)
  let batchTotal = 0
  const items = []
  async function read(index:number, offset:number, count:number) {
    check()
    // A stalled peer may not answer until the native timeout. Release
    // the local handle and partial files immediately on cancellation.
    const cancelled = Promise.withResolvers<never>()
    const stop = () => cancelled.reject(signal.reason)
    signal.addEventListener('abort',stop,{once:true})
    let block
    try { block = await Promise.race([selection.readFile(index,offset,count),cancelled.promise]) }
    finally { signal.removeEventListener('abort',stop) }
    check()
    if (!block || !block.length || (count ? block.length > count : block.length !== 8)) throw failed()
    return block
  }
  for (const entry of list) {
    const total = entry.size ?? Number((await read(entry.index,0,0)).readBigUInt64LE())
    batchTotal += total
    if (batchTotal > limit) throw tooLarge()
    items.push({ ...entry, total })
  }
  let last = 0
  for (const {name,index,dir,total} of items) {
    check()
    const file = path.join(folder,name)
    const update = (bytes:number) => progress({name:path.basename(name),index,count:list.length,bytes,total,batchTotal})
    await fs.mkdir(dir ? file : path.dirname(file), {recursive:true})
    if (dir) { update(0); continue }
    const out = await fs.open(file,'wx',0o600)
    try {
      let bytes = 0
      update(0)
      while (bytes < total) {
        const block = await read(index,bytes,Math.min(total-bytes,512*1024))
        await out.writeFile(block,{signal})
        bytes += block.length
        if (Date.now()-last >= 120 || bytes === total) { update(bytes); last = Date.now() }
      }
    } finally { await out.close() }
  }
  return [...new Set(items.map(item => path.join(folder,item.name.split(path.sep)[0])))]
}

async function receiveApple({signal,progress,check,folder}:Job, urls:string[], open:OpenCopy) {
  const items = urls.map(finderItem)
  const files:string[] = []
  let remaining = limit
  for (const [index,item] of items.entries()) {
    check()
    let received = 0
    const result = await withCopy((id,upload) => open(id,upload,true), false, signal, data => {
      check()
      received = data.bytes
      progress({...data,index,count:items.length,batchTotal:items.length === 1 ? data.batchTotal : null})
    }, job => download(job,item.path,folder,remaining))
    if (!result) throw failed()
    files.push(result)
    remaining -= received
  }
  return files
}

// The OS clipboard refers to real paths. Keep them after the viewer closes.
// Allow a grace period for a shell copy already reading the previous selection.
const stages = new Map<string,NodeJS.Timeout>()
async function remove(folder:string) {
  clearInterval(stages.get(folder))
  stages.delete(folder)
  await fs.rm(folder,{recursive:true,force:true,maxRetries:3}).catch(() => {})
}
export async function clearClipboardStages() {
  await Promise.all([...stages.keys()].map(remove))
}

export async function receiveClipboard(selection:Selection, host:FileClipboard, version:number,
  open:OpenCopy, signal:AbortSignal, progress:Progress, enabled:()=>boolean) {
  const check = () => {
    signal.throwIfAborted()
    if (!enabled() || !selection.current() || host.clipboardVersion() !== version) throw changed()
  }
  check()
  const folder = await fs.mkdtemp(path.join(os.tmpdir(),'LinkDesk-clipboard-'))
  try {
    const job = {selection,signal,progress,check,folder}
    const urls = selection.urls(), data = selection.descriptors()
    const files = urls?.length ? await receiveApple(job,urls,open) : data ? await receiveRdp(job,data) : []
    check()
    if (!files.length) throw invalid()
    // A Windows clipboard reader can briefly hold OpenClipboard during
    // the switch to Explorer. Never overwrite a newer copy on retry.
    for (let wait = 25; !host.writeClipboardFiles(version,files); wait *= 2) {
      if (wait > 400) throw Error('无法写入本机剪贴板，请重新复制。')
      await delay(wait,undefined,{signal})
      check()
    }
    const published = host.clipboardVersion()
    const timer = setInterval(() => {
      if (host.clipboardVersion() === published) return
      clearInterval(timer)
      stages.set(folder,setTimeout(() => void remove(folder),60000).unref())
    }, 30000)
    stages.set(folder,timer.unref())
    return files
  } catch (error) {
    await remove(folder)
    throw error
  }
}
