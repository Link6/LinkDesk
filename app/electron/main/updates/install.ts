import { execFile } from 'node:child_process'
import { existsSync, renameSync, rmSync } from 'node:fs'
import { access, constants, lstat, mkdtemp, readFile, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import electron from 'electron'
import manifest from '../../../package.json' with { type: 'json' }

const run = promisify(execFile)

// Both moves stay on the same volume. If the new bundle cannot be placed,
// restore the original before reporting the error. Never overwrite a backup.
export function replaceBundle(current: string, next: string, backup: string) {
  if (existsSync(backup)) throw Error('旧版备份已存在。')
  renameSync(current, backup)
  try { renameSync(next, current) }
  catch (error) {
    renameSync(backup, current)
    throw error
  }
}

export async function prepareMac(archive: string, current: string, version: string) {
  if (basename(current) !== 'LinkDesk.app' || current.includes('/AppTranslocation/') ||
      !(await lstat(current)).isDirectory()) throw Error('请先把 LinkDesk.app 移至可写的应用程序目录。')
  const parent = dirname(current)
  const stage = await mkdtemp(join(parent, '.LinkDesk-'))
  const next = join(stage, 'LinkDesk.app')
  const backup = join(parent, 'LinkDesk-v' + manifest.version + '.app')
  try {
    if (existsSync(backup)) throw Error('请先移走已有的 ' + basename(backup) + ' 备份。')
    await run('/usr/bin/ditto', ['-x', '-k', archive, stage])
      .catch(() => { throw Error('无法解压更新包，请检查可用空间和应用目录的写入权限。') })
    const contents = join(next, 'Contents')
    const info = JSON.parse(await readFile(join(contents, 'Resources/app/package.json'), 'utf8'))
    if (!(await lstat(next)).isDirectory() || info.version !== version || info.productName !== 'LinkDesk' ||
        info.main !== manifest.main) throw Error('Mac 更新包版本或应用信息不匹配。')
    await access(join(contents, 'MacOS/LinkDesk'), constants.X_OK)
    await access(join(contents, 'Resources/app', manifest.main))
    await access(join(contents, 'Resources/native/linkdesk.node'))
    return { stage, next, backup }
  } catch (error) {
    await rm(stage, { recursive:true, force:true }).catch(() => {})
    throw error
  }
}

export async function installPackage(file: string, version: string, idle: () => boolean) {
  const { app, dialog } = electron
  if (process.platform === 'win32') {
    // The setup writes a new versioned directory. Never stop running sessions.
    await run(file, ['--update'], { windowsHide:false })
      .catch(() => { throw Error('安装未完成，请检查是否已安装此版本，或重新检查更新。') })
    return '已安装 v' + version + '。结束会话并退出后，从开始菜单启动新版。'
  }
  const current = resolve(dirname(process.execPath), '../..')
  const { stage, next, backup } = await prepareMac(file, current, version)
  await rm(file, { force:true }).catch(() => {})
  if (!idle()) {
    await rm(stage, { recursive:true, force:true })
    throw Error('请先结束所有远程会话和文件操作，再安装更新。')
  }
  // The main process drains the engine before will-quit. Do not switch files
  // underneath the running app, or schedule a relaunch if replacement failed.
  app.once('will-quit', () => {
    try {
      replaceBundle(current, next, backup)
      app.relaunch()
    } catch {
      dialog.showErrorBox('更新未完成', '请检查应用程序目录的写入权限。旧版位置为 ' + current + ' 或 ' + backup)
    } finally {
      try { rmSync(stage, { recursive:true, force:true }) } catch { /* Best effort after the swap. */ }
    }
  })
  app.quit()
  return '正在重启 LinkDesk…'
}
