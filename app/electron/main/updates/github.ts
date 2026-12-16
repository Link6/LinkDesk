import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { isNewer, setupName } from './updates.cjs'

const latest = 'https://api.github.com/repos/Link6/LinkDesk/releases/latest'
const downloads = 'https://github.com/Link6/LinkDesk/releases/download/'
const maxSize = 1024 ** 3

export type Release = { version: string, file: string, size: number, sha256: string }

export function selectRelease(data: unknown, current: string, platform: string): Release | null {
  if (!data || typeof data !== 'object' || !('draft' in data) || data.draft !== false ||
      !('prerelease' in data) || data.prerelease !== false || !('tag_name' in data) ||
      typeof data.tag_name !== 'string' || !data.tag_name.startsWith('v')) {
    throw Error('GitHub 未返回有效的正式版本。')
  }
  const version = data.tag_name.slice(1)
  if (!isNewer(version, current)) return null
  if (platform !== 'win32' && platform !== 'darwin') throw Error('当前系统不支持更新。')
  const file = platform === 'win32' ? setupName(version) : 'LinkDesk-v' + version + '-macOS-arm64-preview.zip'
  const assets = 'assets' in data && Array.isArray(data.assets) ? data.assets.filter(item => item?.name === file) : []
  const asset = assets[0]
  if (assets.length !== 1 || asset.state !== 'uploaded' || !Number.isSafeInteger(asset.size) ||
      asset.size <= 0 || asset.size > maxSize || typeof asset.digest !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) {
    throw Error('GitHub 上的 v' + version + ' 缺少匹配的安装包或 SHA-256 摘要。')
  }
  return { version, file, size:asset.size, sha256:asset.digest.slice(7) }
}

async function request(url: string, signal: AbortSignal, fetcher: typeof fetch) {
  for (let redirects = 0; redirects <= 3; redirects++) {
    const response = await fetcher(url, {
      signal, redirect:'manual', credentials:'omit', cache:'no-store',
      headers:{ 'User-Agent':'LinkDesk-Updater', Accept:url === latest ? 'application/vnd.github+json' : 'application/octet-stream' }
    }).catch(() => { throw Error('无法连接 GitHub，请检查网络后重试。') })
    if (response.status === 200 && response.body) return response.body
    await response.body?.cancel()
    if (response.status === 404) throw Error('未找到公开的 GitHub 版本或安装包。')
    if (response.status === 403 || response.status === 429) throw Error('GitHub 暂时限制访问，请稍后重试。')
    const location = response.headers.get('location')
    if (url === latest || !location || ![301,302,303,307,308].includes(response.status)) {
      throw Error('GitHub 请求失败（HTTP ' + response.status + '）。')
    }
    const next = new URL(location, url)
    if (next.origin !== 'https://release-assets.githubusercontent.com' || next.username || next.password) {
      throw Error('安装包下载地址无效。')
    }
    url = next.href
  }
  throw Error('安装包下载重定向次数过多。')
}

export async function checkGitHub(current: string, platform: string, fetcher = fetch) {
  const body = await request(latest, AbortSignal.timeout(15000), fetcher)
  const buffers: Uint8Array[] = []
  let size = 0
  for await (const chunk of body) {
    size += chunk.length
    if (size > 1024 * 1024) throw Error('GitHub 版本信息过大。')
    buffers.push(chunk)
  }
  let data: unknown
  try { data = JSON.parse(Buffer.concat(buffers).toString()) }
  catch { throw Error('无法解析 GitHub 版本信息。') }
  return selectRelease(data, current, platform)
}

export async function download(release: Release, destination: string, progress: (percent: number) => void, fetcher = fetch) {
  // Pin the name and digest from the check. Never accept a URL or a path from IPC or the release notes.
  const url = downloads + 'v' + release.version + '/' + release.file
  const file = await open(destination, 'wx', 0o700)
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 90000)
  try {
    const body = await request(url, controller.signal, fetcher)
    const hash = createHash('sha256')
    let received = 0, last = -1
    for await (const bytes of body) {
      timeout.refresh()
      received += bytes.length
      if (received > release.size) throw Error('安装包超过预期大小。')
      hash.update(bytes)
      await file.writeFile(bytes)
      const percent = Math.floor(100 * received / release.size)
      if (percent !== last) {
        last = percent
        progress(percent)
      }
    }
    if (received !== release.size || hash.digest('hex') !== release.sha256) {
      throw Error('GitHub 安装包校验失败，已取消更新。')
    }
  } catch (error) {
    if (controller.signal.aborted || error instanceof TypeError) throw Error('下载中断，请检查网络后重试。')
    throw error
  } finally {
    clearTimeout(timeout)
    await file.close()
  }
}
