// Apple Screen Sharing FileCopy v1. The native port adds the envelope and
// session ID. No path, archive, or packet received here goes to the web page.
import { constants, createInflate, deflateSync, inflateSync } from 'node:zlib'
import { randomInt } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { TransferProgress } from '../../../../contracts/viewer-ui.ts'

export type FilePort = {
  takeOffer(): Buffer | null
  dropAt(x: number, y: number, rawSize: number, data: Buffer): Promise<void>
  write(command: number, data: Buffer): Promise<void>
  receive(): Promise<Buffer | null>
  close(): void
}
export type OpenCopy = (id: number, upload: boolean, clipboard?: boolean) => Promise<FilePort | null>
type Progress = (data: TransferProgress) => void
type Job = { port: FilePort, signal: AbortSignal, progress: Progress, cancel: () => Promise<void> }
export type Point = { x: number, y: number }
const maxDrag = 8 * 1024 * 1024
const utf8 = new TextDecoder('utf8', { fatal:true })
const empty = Buffer.alloc(0)
const invalid = () => Error('Mac 返回的文件信息无效或不完整。')
const failed = () => Error('屏幕共享文件传输中断，请检查远端权限和连接。')

export function component(name: string) {
  if (!name || /[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name) ||
      /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name) ||
      Buffer.byteLength(name) > 255) throw Error('文件名不兼容，请重命名后重试。')
  return name
}

function number(value: number) {
  const word = Buffer.alloc(4)
  word.writeUInt32BE(value)
  return word
}
function counted(data: Buffer) { return Buffer.concat([number(data.length), data]) }

// Share a name, never the Windows user's local directory.
export function offer(names: string | string[]) {
  const items = Array.isArray(names) ? names : [names]
  if (!items.length || items.length > 256) throw Error('请一次选择 1 到 256 个项目。')
  const raw = Buffer.concat(items.flatMap(name => [number(1), counted(Buffer.from('public.file-url')), number(0), number(0),
    counted(Buffer.from('file:///' + encodeURIComponent(component(name))))]))
  if (raw.length > 65536) throw Error('文件名列表过长，请分批发送。')
  return { length:raw.length, data:deflateSync(raw, { finishFlush:constants.Z_SYNC_FLUSH }) }
}

// A drag can contain rich text or previews. Only accept an actual file URL
// from Finder. Never interpret plain text or an Internet URL as a Mac path.
export function draggedItems(frame: Buffer) {
  if (frame.length < 16 || frame[0] !== 0x20 || frame.readUInt32BE(12) !== frame.length - 16 ||
      frame.readUInt32BE(8) > maxDrag) throw invalid()
  const raw = inflateSync(frame.subarray(16), { maxOutputLength:maxDrag, finishFlush:constants.Z_SYNC_FLUSH })
  if (raw.length !== frame.readUInt32BE(8)) throw invalid()
  let pos = 0
  function word() {
    if (pos + 4 > raw.length) throw invalid()
    pos += 4
    return raw.readUInt32BE(pos - 4)
  }
  function field() {
    const size = word()
    pos += size
    if (pos > raw.length) throw invalid()
    return raw.subarray(pos - size, pos)
  }
  const paths: {path:string, directory:boolean}[] = []
  while (pos < raw.length) {
    const flavors = word()
    if (flavors > 256 || paths.length >= 256) throw invalid()
    let source
    for (let i = 0; i < flavors; i++) {
      const type = field().toString()
      word()
      const tags = word()
      if (tags > 256) throw invalid()
      for (let j = 0; j < tags; j++) { field(); field() }
      const value = field()
      if (type !== 'public.file-url' || !value.length) continue
      source = finderItem(utf8.decode(value))
    }
    if (!source) return []
    paths.push(source)
  }
  return paths
}

export function finderItem(value:string) {
  if (!/^file:\/\/(?:localhost)?\//i.test(value) || /[\x00-\x1f\\?#]|%2f/i.test(value) ||
      /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(value)) throw invalid()
  let remote
  try { remote = decodeURIComponent(new URL(value).pathname) } catch { throw invalid() }
  const directory = remote.endsWith('/')
  if (directory) remote = remote.slice(0,-1)
  if (!remote.startsWith('/') || remote.startsWith('//') || /[\x00-\x1f]/.test(remote)) throw invalid()
  component(path.posix.basename(remote))
  return { path:remote, directory }
}

function start(remote: string, send: boolean) {
  const bytes = Buffer.from(remote)
  if (!bytes.length || bytes.length > 1023 || remote.includes('\0')) throw invalid()
  const payload = Buffer.alloc(11 + bytes.length)
  payload.writeUInt32BE(send ? 1 : 0)
  payload.writeUInt16BE(bytes.length, 8)
  bytes.copy(payload, 10)
  return payload
}

async function next(job: Job, destination = false) {
  job.signal.throwIfAborted()
  let expired = false
  const timer = setTimeout(() => {
    expired = true
    // Closing the port after sending cancel also wakes the pending reader.
    void job.cancel()
  }, destination ? 5000 : 30000)
  try {
    const packet = await job.port.receive()
    job.signal.throwIfAborted()
    if (expired && destination) throw Error('访达未确认落点，请在可写文件夹的空白处重试。')
    if (expired || !packet) throw failed()
    return packet
  } finally { clearTimeout(timer) }
}

function reply(packet: Buffer) {
  if (packet.length < 14 || packet[0] !== 0x22 || packet.readUInt32BE(2) !== packet.length - 6 ||
      packet.readUInt16BE(6) !== 1) throw invalid()
  const command = packet.readUInt16BE(8)
  const body = packet.subarray(14)
  if (command === 5 || (command === 200 && (body.length < 2 || body.readInt16BE() !== 0))) throw failed()
  return { command, body }
}

export async function withCopy<T>(open: OpenCopy, upload: boolean, signal: AbortSignal,
  progress: Progress, run: (job: Job) => Promise<T>) {
  signal.throwIfAborted()
  const port = await open(randomInt(1, 0x7fffffff), upload)
  if (!port) return null
  let stopping: Promise<void> | undefined
  const cancel = () => {
    stopping ??= port.write(5, empty).catch(() => {}).finally(() => port.close())
    return stopping
  }
  signal.addEventListener('abort', cancel, { once:true })
  try {
    signal.throwIfAborted()
    return await run({ port, signal, progress, cancel })
  } catch (e) {
    await cancel()
    throw e
  } finally {
    signal.removeEventListener('abort', cancel)
    port.close()
  }
}

export async function dropDirectory(job: Job, at: Point, names: string | string[]) {
  const drag = offer(names)
  await job.port.dropAt(at.x, at.y, drag.length, drag.data)
  const packet = await next(job, true)
  if (packet.length < 13 || packet[0] !== 0x1e || packet.readUInt32BE(8) !== packet.length - 12) throw invalid()
  const folder = utf8.decode(packet.subarray(12)).replace(/\0$/, '')
  if (!folder.startsWith('/') || /[\x00-\x1f]/.test(folder)) throw invalid()
  return folder
}

type Entry = { file:string, name:string, depth:number, dir:boolean, size:number, mtime:number }
export async function listTree(source:string | string[], signal:AbortSignal) {
  const entries:Entry[] = []
  async function visit(file:string, depth:number) {
    signal.throwIfAborted()
    if (entries.length >= 50000 || depth > 128) throw Error('文件夹过大，请拆分后发送。')
    const stat = await fs.lstat(file)
    const dir = stat.isDirectory()
    if (!dir && !stat.isFile()) throw Error('不支持传输链接或特殊文件。')
    entries.push({ file, name:component(path.basename(file)), depth, dir, size:dir ? 0 : stat.size, mtime:stat.mtimeMs })
    if (dir) {
      for (const child of await fs.readdir(file)) await visit(path.join(file,child),depth + 1)
    }
  }
  const roots = Array.isArray(source) ? source : [source]
  if (!roots.length || roots.length > 256) throw Error('请一次选择 1 到 256 个项目。')
  const names = new Set<string>()
  for (const file of roots) {
    if (!path.isAbsolute(file)) throw Error('无法读取本机文件。')
    const name = component(path.basename(file)).normalize().toLowerCase()
    if (names.has(name)) throw Error('所选项目有同名文件，请分批发送。')
    names.add(name)
    await visit(file,0)
  }
  return entries
}

// Use a single Finder drop for the entire selection. Repeating it per
// file could target a different folder if the first item moved the icons.
export async function uploadAt(job:Job, files:string[], at:Point, current:()=>boolean) {
  const tree = await listTree(files,job.signal)
  const names = tree.filter(item => item.depth === 0).map(item => item.name)
  const check = () => {
    job.signal.throwIfAborted()
    if (!current()) throw Error('窗口或剪贴板已更改，请重新粘贴。')
  }
  check()
  const folder = await dropDirectory(job,at,names)
  check()
  await upload(job,tree,folder)
  return names.length === 1 ? names[0] : names.length + ' 项'
}

// NewItem has a fixed 104-byte body before its counted UTF-8 name.
// File data and resource fork lengths are separate on the Mac.
function item(entry:Entry) {
  const name = Buffer.from(entry.name)
  const body = Buffer.alloc(105 + name.length)
  body[0] = entry.dir ? 2 : 1
  body.writeBigUInt64BE(BigInt(entry.size),42)
  body.writeUInt16BE(entry.depth,92)
  body.writeUInt16BE(entry.dir ? 0o40755 : 0o100644, 94)
  body.writeUInt16BE(name.length,100)
  name.copy(body,104)
  return body
}

export async function upload(job:Job, tree:Entry[], directory:string) {
  const { port, signal, progress } = job
  const total = tree.reduce((sum, e) => sum + e.size, 0)
  const files = tree.filter(e => !e.dir).length
  const info = Buffer.alloc(52)
  // Logical and physical bytes, files, additional forks and directories.
  for (const [i,n] of [total,total,files,0,tree.length - files].entries()) info.writeBigUInt64BE(BigInt(n), 8 + i*8)
  info.writeUInt32BE(4096,48)
  signal.throwIfAborted()
  progress({ name:tree[0].name, index:0, count:tree.length, bytes:0, total:Math.max(1,tree[0].size), batchTotal:total })
  await port.write(2, start(directory, false))
  let done = false, rejection: unknown
  // Drain progress while uploading, without letting a stale or early success
  // acknowledge data which has not even been submitted yet.
  const result = (async () => {
    for (;;) {
      const { command } = reply(await next(job))
      if (command === 200 && done) return
      if (command !== 300) throw failed()
    }
  })().catch(e => { rejection = e })
  const check = () => { signal.throwIfAborted(); if (rejection) throw rejection }
  await port.write(100,info)
  for (const [index,entry] of tree.entries()) {
    check()
    await port.write(101,item(entry))
    const update = (bytes:number) => progress({ name:entry.name,index,count:tree.length,bytes,total:entry.size,batchTotal:total })
    if (entry.dir) { update(0); continue }
    const handle = await fs.open(entry.file,'r')
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size !== entry.size || stat.mtimeMs !== entry.mtime) throw Error('文件已变化，请重新发送。')
      let bytes = 0, last = 0
      const block = Buffer.alloc(4 + 64*1024)
      while (bytes < entry.size) {
        check()
        const { bytesRead } = await handle.read(block,4,Math.min(entry.size-bytes,block.length-4),bytes)
        if (!bytesRead) throw Error('源文件读取不完整。')
        block.writeUInt32BE(bytesRead)
        await port.write(102,block.subarray(0,bytesRead+4))
        bytes += bytesRead
        if (Date.now()-last > 120) { update(bytes); last = Date.now() }
      }
      if ((await handle.stat()).mtimeMs !== entry.mtime) throw Error('文件已变化，请重新发送。')
      update(bytes)
    } finally { await handle.close() }
  }
  check()
  done = true
  await port.write(104,Buffer.alloc(4))
  await result
  check()
}

// The sender keeps one zlib dictionary for the whole transfer. Each 103
// message ends in Z_SYNC_FLUSH, not necessarily at the end of a zlib stream.
function dataDecoder() {
  const stream = createInflate()
  let chunks:Buffer[] = [], remaining = 0
  let rejectBlock: ((e:Error) => void) | undefined
  stream.on('error', () => rejectBlock?.(invalid()))
  stream.on('data', (chunk:Buffer) => {
    remaining -= chunk.length
    if (remaining < 0) stream.destroy(invalid())
    else chunks.push(chunk)
  })
  async function decode(command:number, body:Buffer) {
    if (command === 102 && body.length >= 4 && body.readUInt32BE() === body.length - 4) return body.subarray(4)
    if (command !== 103 || body.length < 10 || body.readUInt16BE() !== 1 ||
        body.readUInt32BE(6) !== body.length - 10 || body.readUInt32BE(2) > 4*1024*1024) throw invalid()
    remaining = body.readUInt32BE(2)
    chunks = []
    try {
      await new Promise<void>((resolve,reject) => {
        rejectBlock = reject
        stream.write(body.subarray(10), err => err ? reject(invalid()) : resolve())
      })
      if (remaining !== 0) throw invalid()
      return Buffer.concat(chunks)
    } finally { rejectBlock = undefined }
  }
  return { decode, close: () => stream.destroy() }
}

// 'directory' is a freshly created private staging directory. Build the tree
// from individual components and depth only. No absolute Mac paths, alternate
// data streams, links, or overwriting an earlier entry.
export async function download(job:Job, remote:string, directory:string, limit = Infinity) {
  const { signal, port, progress } = job
  const rootName = component(path.posix.basename(remote))
  const parents = [directory]
  let output:fs.FileHandle|undefined
  let pending = 0, resource = 0, entries = 0, total = 0, bytes = 0, last = 0
  let gotInfo = false, root = ''
  await port.write(1, start(remote,true))
  const decoder = dataDecoder()
  try {
    for (;;) {
      const { command, body } = reply(await next(job))
      if (command === 100 && !gotInfo && body.length >= 52) {
        gotInfo = true
        total = Number(body.readBigUInt64BE(8))
        if (total > limit) throw Error('剪贴板文件过大，请拆分后复制。')
        if (!Number.isSafeInteger(total)) total = 0
        progress({name:rootName,index:0,count:1,bytes:0,total,batchTotal:total || null})
        continue
      }
      if (!gotInfo) throw invalid()
      if (command === 102 || command === 103) {
        const data = await decoder.decode(command,body)
        if (!data.length) throw invalid()
        if (pending && output && data.length <= pending) {
          await output.writeFile(data)
          pending -= data.length
          bytes += data.length
        } else if (!pending && data.length <= resource) {
          resource -= data.length
        } else throw invalid()
      } else {
        if (pending || resource) throw invalid()
        await output?.close()
        output = undefined
        if (command === 104 && root) {
          if (body.length < 4 || body.readInt32BE() !== 0) throw failed()
          progress({name:rootName,index:0,count:1,bytes,total:bytes,batchTotal:bytes})
          return root
        }
        if (command !== 101 || body.length < 104 || ++entries > 50000) throw invalid()
        const depth = body.readUInt16BE(92), length = body.readUInt16BE(100)
        if (depth >= parents.length || depth > 128 || length + 104 > body.length || (!depth && root)) throw invalid()
        const name = component(utf8.decode(body.subarray(104,104+length)))
        if (!depth && name.normalize() !== rootName.normalize()) throw invalid()
        const file = path.join(parents[depth], name)
        if (!depth) root = file
        parents.length = depth+1
        if (body[0] === 2) {
          await fs.mkdir(file)
          parents.push(file)
        } else if (body[0] === 1) {
          pending = Number(body.readBigUInt64BE(42))
          resource = Number(body.readBigUInt64BE(34))
          if (!Number.isSafeInteger(pending + resource)) throw invalid()
          if (bytes + pending > limit) throw Error('剪贴板文件过大，请拆分后复制。')
          if (!depth) total = pending
          output = await fs.open(file, 'wx')
        } else throw Error('无法从 Mac 接收链接或特殊文件。')
      }
      signal.throwIfAborted()
      if (Date.now()-last > 150) {
        progress({ name:rootName, index:0, count:1, bytes, total, batchTotal:total && total >= bytes ? total : null })
        last = Date.now()
      }
    }
  } finally { decoder.close(); await output?.close() }
}
