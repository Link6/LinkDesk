// @ts-check
/** @typedef {import('./engine.ts').NativeModule & { version(): string }} InstalledModule */
const root = require('../../root.cjs')
const path = require('node:path')
const fs = require('node:fs/promises')
const { createHash } = require('node:crypto')
const { version } = require('../../../package.json')

/** @param {string} platform */
function desktopFeatures(platform) {
  const windows = platform === 'win32'
  return {
    platform,
    windows,
    nativeFullScreen: platform === 'darwin',
    appMenu: platform === 'darwin',
    directoryUpdates: windows,
    /** @param {import('../../../../contracts/device.ts').Endpoint['mode']} mode */
    modifierHelper: mode => windows && (mode === 'ard' || mode === 'ard-high-performance')
  }
}

/** @param {string} platform @param {string} arch */
function runtime(platform, arch) {
  if (platform === 'darwin' && arch === 'arm64') return /** @type {const} */ ({
    platform, arch, triple:'aarch64-apple-darwin', library:'liblinkdesk_node.dylib',
    caption:{ titleBarStyle:'hidden', trafficLightPosition:{ x:14, y:14 } }
  })
  if (platform === 'win32' && arch === 'x64') return /** @type {const} */ ({
    platform, arch, triple:'x86_64-pc-windows-msvc', library:'linkdesk_node.dll',
    caption:{ titleBarStyle:'hidden', titleBarOverlay:{ color:'#00000000', symbolColor:'#32465e', height:38 } }
  })
  throw Error('此版本支持 Apple 芯片的 Mac 和 Windows x64。')
}
/** @param {ReturnType<typeof runtime>} target @param {string | null} [resources] */
function nativeDirectory(target, resources) {
  return resources ? path.join(resources,'native') : path.join(root,'.cache','native',target.triple)
}
// Load only our own versioned in-process module. A failed check must never
// fall back to an adjacent executable, another installation or PATH.
/** @param {ReturnType<typeof runtime>} target @param {string | null} [resources] */
async function checkedModule(target, resources) {
  const directory = nativeDirectory(target, resources)
  const file = path.join(directory,'linkdesk.node')
  const manifest = path.join(directory,'module.json')
  if (!(await fs.lstat(file).catch(() => null))?.isFile()) throw Error('缺少 LinkDesk 内置模块，请重新解压完整安装包。')
  /** @type {unknown} */
  const info = await fs.readFile(manifest, 'utf8').then(JSON.parse).catch(() => null)
  const checksum = createHash('sha256').update(await fs.readFile(file)).digest('hex')
  if (!info || typeof info !== 'object' || !('sha256' in info) || checksum !== info.sha256 ||
      !('target' in info) || info.target !== target.triple || !('version' in info) || info.version !== version) {
    throw Error('LinkDesk 内置模块校验未通过，请重新解压完整安装包。')
  }
  return file
}
/** @param {unknown} native @returns {native is InstalledModule} */
function compatible(native) {
  return !!native && typeof native === 'object' && 'start' in native && typeof native.start === 'function' &&
    'version' in native && typeof native.version === 'function' && native.version() === version
}
/** @param {ReturnType<typeof runtime>} target @param {string | null} [resources] */
async function loadModule(target, resources) {
  const file = await checkedModule(target, resources)
  try {
    /** @type {unknown} */
    const native = require(file)
    if (compatible(native)) return native
  } catch { /* Native loader diagnostics may include local paths. */ }
  throw Error('无法加载 LinkDesk 内置模块，请核对系统架构和版本。')
}
module.exports = { desktopFeatures, runtime, nativeDirectory, checkedModule, loadModule }
