const root = require('../electron/root.cjs')
// Works on either macOS or Windows. Use zip metadata instead of extracting
// the framework symlinks or POSIX permissions onto a Windows filesystem.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const { Resvg } = require('@resvg/resvg-js')
const { version, devDependencies: { electron } } = require('../package.json')
const { runtime } = require('../electron/main/connection/runtime.cjs')
const { stageResources } = require('./release-files.cjs')

const dir = path.join(root, '.cache/mac/arm64')
const archive = path.join(root, 'dist', process.argv.includes('--local') ? 'local' : '', 'LinkDesk-v' + version + '-macOS-arm64-preview.zip')
const target = runtime('darwin', 'arm64')
const verify = process.argv.includes('--verify')
const runtimeName = 'electron-v' + electron + '-darwin-arm64.zip'
const python = process.platform === 'win32' ? 'python' : 'python3'
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
function dependency(name, sha, url) {
  const file = path.join(dir, name)
  if (!fs.existsSync(file)) {
    const tmp = file + '-' + randomUUID() + '.part'
    try {
      execFileSync(process.platform === 'win32' ? 'curl.exe' : 'curl',
        ['-fLsS', '--proto', '=https', '--proto-redir', '=https', '--retry', '2', '-o', tmp, url],
        { stdio:'inherit', windowsHide:true })
      if (hash(tmp) !== sha) throw Error(name + ' checksum mismatch')
      fs.renameSync(tmp, file)
    } finally { fs.rmSync(tmp, {force:true}) }
  }
  if (hash(file) !== sha) throw Error(name + ' checksum mismatch')
  return file
}
function icon() {
  const header = (code, length) => {
    const h = Buffer.alloc(8)
    h.write(code, 0, 'ascii')
    h.writeUInt32BE(length + 8, 4)
    return h
  }
  const svg = fs.readFileSync(path.join(root,'frontend/assets/brand.svg'))
  const sizes = { icp4:16, icp5:32, icp6:64, ic07:128, ic08:256, ic09:512, ic10:1024,
    ic11:32, ic12:64, ic13:256, ic14:512 }
  const body = Buffer.concat(Object.entries(sizes).flatMap(([code,value]) => {
    const png = new Resvg(svg, {fitTo:{ mode:'width', value }}).render().asPng()
    return [header(code, png.length), png]
  }))
  return Buffer.concat([header('icns',body.length),body])
}
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid release version')
fs.mkdirSync(dir, {recursive:true})
fs.mkdirSync(path.dirname(archive), {recursive:true})
if (!verify) {
  require('./build-native.cjs').buildNative(target)
  require('../electron/main/files/deferred-files.ts').buildClipboardOwner(dir)
}
const shell = dependency(runtimeName, require('../node_modules/electron/checksums.json')[runtimeName],
  'https://github.com/electron/electron/releases/download/v' + electron + '/' + runtimeName)
const staging = fs.mkdtempSync(path.join(dir,'stage-'))
try {
  stageResources(staging,target)
  fs.writeFileSync(path.join(staging,'LinkDesk.icns'), icon())
  execFileSync(python, [path.join(root, 'scripts/mac-package.py'), verify ? 'verify' : 'build',
    archive, staging, shell, version], {stdio:'inherit',windowsHide:true})
  const checksum = hash(archive) + '  ' + path.basename(archive) + '\n'
  if (verify) {
    if (checksum !== fs.readFileSync(archive + '.sha256', 'utf8')) throw Error('Archive checksum mismatch')
  } else fs.writeFileSync(archive + '.sha256', checksum)
  console.log(checksum.trim())
} finally {
  fs.rmSync(staging, {recursive:true, force:true})
}
