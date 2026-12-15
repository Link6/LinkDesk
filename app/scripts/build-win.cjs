const root = require('../electron/root.cjs')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { Resvg } = require('@resvg/resvg-js')
const { NtExecutable, NtExecutableResource, Resource, Data } = require('resedit')
const { stageResources } = require('./release-files.cjs')
const { runtime: runtimeConfig } = require('../electron/main/connection/runtime.cjs')
const { productName, version } = require('../package.json')

if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Run on Windows x64')
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Expected a three-part release version')
const engine = runtimeConfig('win32','x64')
require('./build-native.cjs').buildNative(engine)
// A source checkout has no update signing key. Keep local builds separate
// so they can never replace the installer referenced by a signed manifest.
const local = process.argv.includes('--local')
const dist = path.join(root, 'dist', local ? 'local' : '')
const folder = productName + '-v' + version
const output = path.join(dist, folder)
const resources = path.join(output, 'resources')
// Never include stale files or a previously extracted user's additions in a release.
if (!/^LinkDesk-v\d+\.\d+\.\d+$/.test(folder)) throw Error('Unexpected release directory')
if (fs.existsSync(output)) {
  if (path.dirname(fs.realpathSync(output)) !== fs.realpathSync(dist) || fs.lstatSync(output).isSymbolicLink()) throw Error('Expected a local release directory')
  fs.mkdirSync(path.join(root,'.cache'),{recursive:true})
  fs.renameSync(output,path.join(root,'.cache',folder + '-previous-' + Date.now()))
}
const filename = productName + '.exe'
const runtime = require('electron')

function writeLauncher() {
  const exe = NtExecutable.from(fs.readFileSync(runtime))
  const table = NtExecutableResource.from(exe)
  const svg = fs.readFileSync(path.join(root, 'frontend/assets/brand.svg'))
  const icons = [16, 24, 32, 48, 64, 128, 256].map(size => {
    const png = new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng()
    return Data.RawIconItem.from(png, size, size, 32)
  })
  const ico = new Data.IconFile()
  ico.icons = icons.map(data => ({data}))
  fs.mkdirSync(path.join(root, '.cache'), {recursive:true})
  fs.writeFileSync(path.join(root,'.cache','brand.ico'), Buffer.from(ico.generate()))
  const [group] = Resource.IconGroupEntry.fromEntries(table.entries)
  Resource.IconGroupEntry.replaceIconsForResource(table.entries, group.id, group.lang, icons)
  const [info] = Resource.VersionInfo.fromEntries(table.entries)
  info.setFileVersion(version)
  info.setProductVersion(version)
  for (const language of info.getAllLanguagesForStringValues()) {
    info.setStringValues(language, {
      FileDescription: productName, ProductName: productName, InternalName: filename,
      OriginalFilename: filename, ProductVersion: version, FileVersion: version, CompanyName: ''
    })
  }
  info.outputToResourceEntries(table.entries)
  table.outputResource(exe)
  fs.writeFileSync(path.join(output, filename), Buffer.from(exe.generate()))
}

fs.mkdirSync(output, { recursive: true })
fs.cpSync(path.dirname(runtime), output, { recursive: true,
  filter: file => file !== runtime && path.basename(file) !== 'default_app.asar' })
writeLauncher()
stageResources(resources,engine)
fs.cpSync(path.join(root,'extras'),path.join(output,'extras'),{recursive:true,filter:file=>!file.endsWith('.gitattributes')})
for (const file of ['CHANGELOG.md', 'UPDATES.md', 'MAC.md']) {
  fs.copyFileSync(path.join(root, 'docs', file), path.join(output, file))
}
const readme = fs.readFileSync(path.join(root,'README.md'),'utf8').replaceAll('](docs/', '](')
fs.writeFileSync(path.join(output,'README.md'), readme)
const archive = path.join(dist, folder + '-Windows-x64.zip')
const tar = path.join(process.env.SystemRoot, 'System32', 'tar.exe')
execFileSync(tar, ['-a', '-cf', archive, '-C', dist, folder], { windowsHide: true })
const hash = createHash('sha256').update(fs.readFileSync(archive)).digest('hex')
fs.writeFileSync(archive + '.sha256', hash + '  ' + path.basename(archive) + '\n')
console.log(output, archive, hash, { engine })
const setup = path.join(dist, 'LinkDesk-v' + version + '-Setup-x64.exe')
const setupSource = path.join(root,'.cache','Setup.cs')
fs.writeFileSync(setupSource, '\uFEFF' + fs.readFileSync(path.join(root,'scripts/windows/Setup.cs'),'utf8').replaceAll('__VERSION__',version))
const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
execFileSync(compiler, ['/nologo','/target:winexe','/platform:x64','/optimize+','/r:System.IO.Compression.dll',
  '/r:System.Windows.Forms.dll','/r:System.Drawing.dll','/r:Microsoft.CSharp.dll','/win32icon:' + path.join(root,'.cache','brand.ico'),
  '/resource:' + archive + ',LinkDesk.zip', '/out:' + setup, setupSource], {windowsHide:true,stdio:'inherit'})
const manifest = local ? null : require('./sign-update.cjs').signUpdate(setup, version)
const digest = local ? createHash('sha256').update(fs.readFileSync(setup)).digest('hex')
  : JSON.parse(fs.readFileSync(manifest, 'utf8')).sha256
fs.writeFileSync(setup + '.sha256', digest + '  ' + path.basename(setup) + '\n')
console.log(setup, digest, manifest ?? '(local build)')
