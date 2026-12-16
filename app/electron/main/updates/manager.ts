import electron from 'electron'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Output, UpdateSource } from '../../../../contracts/ipc.ts'
import manifest from '../../../package.json' with { type: 'json' }
import { updater } from './updates.cjs'
import { checkGitHub, download, type Release } from './github.ts'
import { installPackage } from './install.ts'

const { version } = manifest
type Result = Output<'checkUpdate'>
type Services = {
  local: ReturnType<typeof updater> | null
  latest(): Promise<Release | null>
  confirm(release: Release): Promise<boolean>
  download(release: Release, file: string): Promise<void>
  install(file: string, version: string): Promise<string>
}

export function manageUpdates(directory: string, services: Services) {
  let pending: Release | 'directory' | null = null
  let busy = false

  async function check(source: UpdateSource): Promise<Result> {
    if (busy) throw Error('更新操作正在进行，请稍后重试。')
    busy = true
    pending = null
    try {
      if (source !== 'github') {
        if (!services.local) throw Error('当前系统不支持目录更新。')
        const result = await services.local.check(source === 'choose')
        if (result.available) pending = 'directory'
        return result
      }
      const release = await services.latest()
      if (!release) return { message:'当前 v' + version + ' 已是最新版本。' }
      pending = release
      return { available:release.version, message:'GitHub 有新版本 v' + release.version + '（' +
        Math.ceil(release.size / 1024 ** 2) + ' MB）。' }
    } finally { busy = false }
  }

  async function automatic() {
    if (busy || pending) return
    if (services.local) {
      const local = await check('directory').catch(() => null)
      if (local?.available) return local
    }
    const result = await check('github')
    if (result.available) return result
  }

  async function install(): Promise<Result> {
    if (busy || !pending) throw Error('请先检查更新。')
    busy = true
    let stage: string | undefined
    try {
      if (pending === 'directory') {
        const result = await services.local!.install()
        if (result.launched) pending = null
        return result
      }
      const release = pending
      if (!await services.confirm(release)) return { message:'已取消安装。', available:release.version }
      stage = await mkdtemp(join(directory, 'github-update-'))
      const file = join(stage, release.file)
      await services.download(release, file)
      const message = await services.install(file, release.version)
      pending = null
      return { message, launched:true }
    } catch (error) {
      pending = null
      throw error
    } finally {
      if (stage) await rm(stage, { recursive:true, force:true }).catch(() => {})
      busy = false
    }
  }
  return { check, automatic, install }
}

export function desktopUpdates(home: Electron.BrowserWindow, directory: string, windows: boolean,
  idle: () => boolean, progress: (message: string) => void) {
  const { app, dialog } = electron
  return manageUpdates(directory, {
    local:windows ? updater(home, directory) : null,
    latest:() => checkGitHub(version, process.platform),
    confirm:async release => {
      if (!app.isPackaged) throw Error('开发模式仅支持检查 GitHub 版本，请从安装版更新。')
      if (!windows && !idle()) throw Error('请先结束所有远程会话和文件操作，再安装更新。')
      const answer = await dialog.showMessageBox(home, {
        type:'question', title:'更新 LinkDesk', message:'从 GitHub 下载并安装 LinkDesk v' + release.version + '？',
        detail:windows ? '将为当前用户安装到新目录，保留旧版和当前会话。便携版也会安装到开始菜单。' :
          '安装后将自动重启 LinkDesk，旧版会备份到应用所在目录。',
        buttons:['取消','下载并安装'], defaultId:0, cancelId:0, noLink:true
      })
      return answer.response === 1
    },
    download:async (release, file) => {
      await download(release, file, percent => progress('正在下载 v' + release.version + ' · ' + percent + '%'))
      progress('校验通过，正在安装…')
    },
    install:(file, next) => installPackage(file, next, idle)
  })
}
