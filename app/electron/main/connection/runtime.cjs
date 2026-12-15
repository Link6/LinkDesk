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

function runtime(platform, arch) {
  if (platform === 'darwin' && arch === 'arm64') return {
    platform, arch, triple:'aarch64-apple-darwin', library:'liblinkdesk_node.dylib',
    caption:{ titleBarStyle:'hidden', trafficLightPosition:{ x:14, y:14 } }
  }
  if (platform === 'win32' && arch === 'x64') return {
    platform, arch, triple:'x86_64-pc-windows-msvc', library:'linkdesk_node.dll',
    caption:{ titleBarStyle:'hidden', titleBarOverlay:{ color:'#00000000', symbolColor:'#32465e', height:38 } }
  }
  throw Error('此版本支持 Apple 芯片的 Mac 和 Windows x64。')
}
function nativeDirectory(target, resources) {
  return resources ? path.join(resources,'native') : path.join(root,'.cache','native',target.triple)
}
// Load only our own versioned in-process module. A failed check must never
// fall back to an adjacent executable, another installation or PATH.
async function checkedModule(target, resources) {
  const directory = nativeDirectory(target, resources)
  const file = path.join(directory,'linkdesk.node')
  const manifest = path.join(directory,'module.json')
  if (!(await fs.lstat(file).catch(() => null))?.isFile()) throw Error('缺少 LinkDesk 内置模块，请重新解压完整安装包。')
  const info = JSON.parse(await fs.readFile(manifest, 'utf8').catch(() => '{}'))
  const checksum = createHash('sha256').update(await fs.readFile(file)).digest('hex')
  if (checksum !== info.sha256 || info.target !== target.triple || info.version !== version) {
    throw Error('LinkDesk 内置模块校验未通过，请重新解压完整安装包。')
  }
  return file
}
async function loadModule(target, resources) {
  const file = await checkedModule(target, resources)
  try {
    const native = require(file)
    if (native.version() === version && typeof native.start === 'function') return native
  } catch { /* Native loader diagnostics may include local paths. */ }
  throw Error('无法加载 LinkDesk 内置模块，请核对系统架构和版本。')
}
module.exports = { desktopFeatures, runtime, nativeDirectory, checkedModule, loadModule }
