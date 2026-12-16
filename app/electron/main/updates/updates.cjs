// @ts-check
/** @import { KeyLike } from 'node:crypto' */
/** @import { Output } from '../../../../contracts/ipc.ts' */
/** @typedef {{ version: string, file: string, size: number, sha256: string }} Release */
/** @typedef {Release & { signature: string }} Manifest */
/**
 * @typedef {{
 *   version: string,
 *   key(): KeyLike | Promise<KeyLike>,
 *   select(): string | null | Promise<string | null>,
 *   confirm(release: string): boolean | Promise<boolean>,
 *   launch(installer: string): void | Promise<void>
 * }} UpdateServices
 */
const root = require('../../root.cjs')
// The update source is a user-selected folder. A signed record describes
// exactly one x64 setup program. No executable paths or commands come from IPC.
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, verify } = require('node:crypto')
const { version } = require('../../../package.json')

const manifestName = 'linkdesk-update.json'
const limit = 1024 * 1024 * 1024

/** @param {string} value */
function releaseParts(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(value)) {
    throw Error('更新版本号无效。')
  }
  return value.split('.').map(Number)
}

/** @param {string} value @param {string} current */
function isNewer(value, current) {
  const a = releaseParts(value)
  const b = releaseParts(current)
  return (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0
}

/** @param {string} value */
function setupName(value) {
  releaseParts(value)
  return 'LinkDesk-v' + value + '-Setup-x64.exe'
}

/** @param {Release} release */
function signedBytes({ version, file, size, sha256 }) {
  if (file !== setupName(version) || !Number.isSafeInteger(size) || size <= 0 || size > limit ||
      typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw Error('更新清单内容无效。')
  }
  return Buffer.from(JSON.stringify({ version, file, size, sha256 }))
}

/** @param {unknown} value @returns {value is Manifest} */
function manifestFields(value) {
  return !!value && typeof value === 'object' &&
    Object.keys(value).sort().join(',') === 'file,sha256,signature,size,version' &&
    'version' in value && typeof value.version === 'string' &&
    'file' in value && typeof value.file === 'string' &&
    'size' in value && typeof value.size === 'number' &&
    'sha256' in value && typeof value.sha256 === 'string' &&
    'signature' in value && typeof value.signature === 'string'
}

/** @param {string} raw @param {KeyLike} publicKey */
function verifyManifest(raw, publicKey) {
  /** @type {unknown} */
  let manifest
  try { manifest = JSON.parse(raw) } catch { throw Error('无法解析更新清单。') }
  if (!manifestFields(manifest) || !/^[a-zA-Z0-9+/]{86}==$/.test(manifest.signature) ||
    !verify(null, signedBytes(manifest), publicKey, Buffer.from(manifest.signature, 'base64'))) {
    throw Error('更新清单签名无效，已取消更新。')
  }
  return manifest
}

/** @param {string} directory @param {KeyLike} publicKey */
async function readSource(directory, publicKey) {
  const file = path.join(directory, manifestName)
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.size > 4096) throw Error('更新清单无效。')
  const manifest = verifyManifest(await fs.readFile(file, 'utf8'), publicKey)
  const installer = path.join(directory, manifest.file)
  const info = await fs.lstat(installer)
  if (!info.isFile() || info.size !== manifest.size) throw Error('安装程序大小与更新清单不符。')
  return { manifest, installer }
}

// Hash the bytes which will be launched. During installation the very same
// buffers are written to a private local copy, even for a synced source.
/** @param {Awaited<ReturnType<typeof readSource>>} candidate @param {string} [destination] */
async function verifyFile({ manifest, installer }, destination) {
  const source = await fs.open(installer, 'r')
  /** @type {import('node:fs/promises').FileHandle | undefined} */
  let target
  try {
    if (destination) target = await fs.open(destination, 'wx', 0o700)
    const hash = createHash('sha256')
    let total = 0
    /** @type {AsyncIterable<Buffer>} */
    const chunks = source.createReadStream({ autoClose: false, highWaterMark: 512 * 1024 })
    for await (const bytes of chunks) {
      total += bytes.length
      if (total > manifest.size) throw Error('安装程序已更改。')
      hash.update(bytes)
      if (target) await target.writeFile(bytes)
    }
    if (total !== manifest.size || hash.digest('hex') !== manifest.sha256) {
      throw Error('安装程序校验失败，已取消更新。')
    }
  } finally {
    await Promise.all([source.close(), target?.close()])
  }
}

/** @param {Electron.BrowserWindow} home @returns {UpdateServices} */
function electronServices(home) {
  const { dialog, shell } = require('electron')
  return {
    version,
    key: () => fs.readFile(path.join(root, 'electron/main/updates/update-key.pem')),
    select: async () => {
      const answer = await dialog.showOpenDialog(home, {
        title: '选择包含 LinkDesk 更新清单和安装程序的文件夹', properties: ['openDirectory']
      })
      return answer.canceled ? null : answer.filePaths[0]
    },
    confirm: async release => {
      const answer = await dialog.showMessageBox(home, {
        type: 'question', title: '更新 LinkDesk',
        message: '安装 LinkDesk v' + release + '？',
        detail: '将打开已验证的安装程序。现有会话会继续运行，安装后重新启动 LinkDesk 即可使用新版本。',
        buttons: ['取消', '打开安装程序'], defaultId: 0, cancelId: 0, noLink: true
      })
      return answer.response === 1
    },
    launch: async installer => {
      const error = await shell.openPath(installer)
      if (error) throw Error('无法打开安装程序。' + error)
    }
  }
}

/** @param {unknown} error */
function missing(error) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** @param {Electron.BrowserWindow} home @param {string} directory @param {UpdateServices} [services] */
function updater(home, directory, services = electronServices(home)) {
  const settings = path.join(directory, 'update-folder.json')
  /** @type {{ folder: string, signature: string } | null} */
  let pending = null
  let busy = false

  /** @param {boolean} choose @returns {Promise<Output<'checkUpdate'> & { message: string }>} */
  async function check(choose) {
    if (busy) throw Error('更新操作正在进行，请稍后重试。')
    busy = true
    try {
      pending = null
      /** @type {unknown} */
      let folder
      if (choose) {
        folder = await services.select()
        if (!folder) return { message: '已取消选择。' }
      } else {
        try {
          /** @type {unknown} */
          const saved = JSON.parse(await fs.readFile(settings, 'utf8'))
          if (saved && typeof saved === 'object' && 'folder' in saved) folder = saved.folder
        } catch (error) {
          if (!missing(error) && !(error instanceof SyntaxError)) throw error
        }
        if (!folder) return { message: '请先选择更新目录。' }
      }
      if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw Error('更新目录无效，请重新选择。')
      const key = await services.key()
      const candidate = await readSource(folder, key)
      const newer = isNewer(candidate.manifest.version, services.version)
      // On startup avoid reading an entire already-installed setup program
      // from a synced folder. Its signed version is sufficient to skip it.
      if (choose || newer) await verifyFile(candidate)
      if (choose) {
        await fs.writeFile(settings + '.tmp', JSON.stringify({ folder }), { mode: 0o600 })
        await fs.rename(settings + '.tmp', settings)
      }
      if (!newer) {
        return { message: '所选目录没有更新的版本。' }
      }
      pending = { folder, signature: candidate.manifest.signature }
      const available = candidate.manifest.version
      return { available, message: '已验证 LinkDesk v' + available + '，可在连接设置中安装。' }
    } catch (error) {
      if (missing(error)) throw Error('未找到更新清单或安装程序，请检查更新目录。')
      throw error
    } finally { busy = false }
  }

  /** @returns {Promise<Output<'installUpdate'> & { message: string }>} */
  async function install() {
    if (busy || !pending) throw Error('请先检查更新。')
    busy = true
    /** @type {string | undefined} */
    let staging
    try {
      const candidate = await readSource(pending.folder, await services.key())
      if (candidate.manifest.signature !== pending.signature) throw Error('更新清单已更改，请重新检查。')
      if (!await services.confirm(candidate.manifest.version)) return { message: '已取消安装。' }
      staging = await fs.mkdtemp(path.join(directory, 'update-'))
      const installer = path.join(staging, candidate.manifest.file)
      await verifyFile(candidate, installer)
      await services.launch(installer)
      pending = null
      return { message: '安装程序已打开。安装完成并结束当前会话后，请从新版本启动 LinkDesk。', launched: true }
    } catch (error) {
      if (staging) await fs.rm(staging, { recursive: true, force: true }).catch(() => {})
      pending = null
      throw error
    } finally { busy = false }
  }
  return { check, install }
}

module.exports = { updater, manifestName, setupName, signedBytes, verifyManifest, isNewer }
