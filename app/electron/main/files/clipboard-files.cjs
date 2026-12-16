// @ts-check
const { fileURLToPath } = require('node:url')

// In Electron 45 the privileged clipboard's exact text/uri-list type calls
// Chromium ReadFilenames (Explorer CF_HDROP / Finder pasteboard file items).
// A copied link, text path or web custom format is not a file selection.
const uriList = 'text/uri-list'
/** @param {string} name */
const raw = name => 'electron application/osclipboard;format="' + name + '"'
const hdrop = raw('CF_HDROP')
const filename = raw('FileNameW')
const finderURL = raw('public.file-url')
const finderNames = raw('NSFilenamesPboardType')
const maxBytes = 4 * 1024 * 1024

/** @param {string} text @param {boolean} windows */
function fileURLs(text, windows) {
  const paths = []
  for (const line of text.split(/\r\n?|\n/)) {
    if (!/^file:/i.test(line)) continue
    // Reject network locations and ambiguous URLs before URL normalization.
    if (!/^file:\/\/(?:localhost)?\//i.test(line) || /[\x00-\x1f\\?#]/.test(line) ||
        /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(line)) throw Error()
    paths.push(fileURLToPath(line, { windows }))
  }
  return paths
}

/** @param {Buffer} bytes @param {string} type */
function windowsPaths(bytes, type) {
  let wide = true
  if (type === hdrop) {
    // DROPFILES contains a byte offset followed by a double-NUL list.
    const offset = bytes.readUInt32LE(0)
    wide = bytes.readUInt32LE(16) !== 0
    if (offset < 20 || offset >= bytes.length || (wide && offset % 2)) throw Error()
    bytes = bytes.subarray(offset)
  }
  // Never guess the legacy Windows codepage for a non-ASCII path.
  if (!wide && bytes.some(n => n > 127)) throw Error()
  const text = new TextDecoder(wide ? 'utf-16le' : 'utf-8', { fatal:true }).decode(bytes)
  const end = text.indexOf(type === hdrop ? '\0\0' : '\0')
  if (end < 0) throw Error()
  return text.slice(0,end).split('\0')
}

/** @param {string} text */
function finderPaths(text) {
  // Older apps may expose just the XML string array. Do not evaluate a DTD.
  const array = /<array>([\s\S]*?)<\/array>/.exec(text)?.[1]
  if (!array || array.replace(/<string>[^<]*<\/string>/g, '').trim()) throw Error()
  /** @type {Record<string, string>} */
  const entities = { amp:'&', lt:'<', gt:'>', quot:'"', apos:"'" }
  return Array.from(array.matchAll(/<string>([^<]*)<\/string>/g), ([,value]) => {
    if (/&(?!(?:amp|lt|gt|quot|apos);)/.test(value)) throw Error()
    return value.replace(/&(amp|lt|gt|quot|apos);/g, (_,key) => entities[key])
  })
}

/** @param {Buffer} bytes @param {string} type @param {boolean} windows */
function decodePaths(bytes, type, windows) {
  if (type === hdrop || type === filename) return windowsPaths(bytes, type)
  const text = new TextDecoder('utf-8', { fatal:true }).decode(bytes)
  return type === finderNames ? finderPaths(text) : fileURLs(text, windows)
}

/** @param {string} path @param {boolean} windows */
function localFile(path, windows) {
  if (/[\x00-\x1f]/.test(path)) throw Error()
  if (!windows) {
    if (!/^\/[^/]/.test(path) || /\/\.{1,2}(?:\/|$)/.test(path)) throw Error()
    return path
  }
  // Exclude UNC paths, device namespaces and alternate data streams.
  if (!/^[A-Za-z]:[\\/][^:<>|"?*]+$/.test(path)) throw Error()
  const normalized = path.replaceAll('/', '\\')
  if (normalized.split('\\').some(part =>
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part) || /[. ]$/.test(part))) throw Error()
  return normalized
}

/** @param {Pick<Electron.Clipboard, 'read'>} clipboard @param {NodeJS.Platform} [platform] */
async function readClipboardFiles(clipboard, platform = process.platform) {
  const windows = platform === 'win32'
  if (!windows && platform !== 'darwin') return []
  const formats = windows ? [uriList, hdrop, filename] : [uriList, finderNames, finderURL]
  /** @type {Set<string>} */
  const paths = new Set()
  try {
    for (const item of await clipboard.read()) {
      // Prefer the complete list. FileNameW and public.file-url can expose
      // only the first file even when several were selected.
      const type = formats.find(format => item.types.includes(format))
      if (!type) continue
      const blob = await item.getType(type)
      if (!('arrayBuffer' in blob)) throw Error()
      if (blob.size === 0) continue
      if (blob.size > maxBytes) throw Error()
      const bytes = Buffer.from(await blob.arrayBuffer())
      for (const file of decodePaths(bytes, type, windows)) paths.add(localFile(file, windows))
    }
    return [...paths]
  } catch {
    // A system error or URL parser exception can contain local paths.
    throw Error('无法读取剪贴板中的本机文件，请重新复制或使用「发送文件」。')
  }
}

module.exports = { readClipboardFiles }
