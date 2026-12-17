const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { verifyManifest, manifestName, setupName } = require('../../electron/main/updates/updates.cjs')
const { version } = require('../../package.json')
const root = path.resolve(__dirname, '../..')
const local = process.argv.includes('--local')
const dist = path.join(root, 'dist', local ? 'local' : '')
const base = 'LinkDesk-v' + version
const zip = base + '-Windows-x64.zip'
const folder = path.join(dist,base)
const app = path.join(folder,'resources','app')
const setup = setupName(version)
const manifestPath = path.join(dist, manifestName)
let manifest
if (local) {
  assert.ok(!fs.existsSync(manifestPath), 'Local packages must not include an update manifest')
} else {
  const key = fs.readFileSync(path.join(app,'electron/main/updates/update-key.pem'))
  manifest = verifyManifest(fs.readFileSync(manifestPath,'utf8'),key)
  assert.equal(manifest.version,version)
}
for (const file of [zip,setup]) {
  const bytes = fs.readFileSync(path.join(dist,file))
  const digest = createHash('sha256').update(bytes).digest('hex')
  assert.equal(fs.readFileSync(path.join(dist,file + '.sha256'),'utf8').trim(), digest + '  ' + file)
  if (file === manifest?.file) {
    assert.equal(digest,manifest.sha256)
    assert.equal(bytes.length,manifest.size)
  }
  console.log(file,digest)
}
const tar = path.join(process.env.SystemRoot, 'System32', 'tar.exe')
const contents = execFileSync(tar,['-tf',path.join(dist,zip)],{encoding:'utf8',windowsHide:true})
assert.doesNotMatch(contents,/\.cache\/|update-private|sign-update|\/vault\/|devices\.json|\.git\//i)
for (const file of ['LinkDesk.exe','resources/native/linkdesk.node','resources/native/module.json',
  'resources/app/ClipboardOwner.exe','resources/app/RemoteDrag.exe','resources/app/MacModifiers.exe','resources/app/electron/main/windows/windows-modifiers.cjs',
  'resources/app/frontend/file-dialog.html','resources/app/electron/main/files/clipboard-files.cjs','resources/app/electron/main/files/sftp.cjs',
  'resources/app/frontend/dist/home.js','resources/app/frontend/dist/file-dialog.js',
  'resources/app/node_modules/ssh2/lib/client.js',
  'resources/app/electron/main/connection/tcp-health.cjs','resources/app/electron/main/windows/window-placement.cjs',
  'resources/app/frontend/dist/viewer.cjs','resources/app/electron/main/storage/vault.cjs','extras/LinkDesk-Image.applescript','UPDATES.md']) {
  assert.ok(contents.includes(base + '/' + file))
}
const { applicationFiles } = require('../../scripts/release-files.cjs')
for (const name of applicationFiles('win32')) {
  assert.ok(fs.readFileSync(path.join(root,name)).equals(fs.readFileSync(path.join(app,name))),name)
}
const { bundlePages, bundleViewer } = require('../../scripts/build-ui.cjs')
const cache = path.join(root,'.cache')
bundlePages(cache)
bundleViewer(cache)
for (const file of fs.readdirSync(path.join(cache,'frontend/dist'))) {
  assert.ok(fs.readFileSync(path.join(cache,'frontend/dist',file)).equals(fs.readFileSync(path.join(app,'frontend/dist',file))),file)
}
assert.doesNotMatch(contents,/\/zdesk(\.exe)?\s*$|\/resources\/(client|gateway)\//im)
assert.doesNotMatch(contents,/\/node_modules\/ssh2\/(examples|test|util)\/|sshcrypto\.node/i)
assert.equal(typeof require(path.join(app,'node_modules/ssh2')).Client,'function')
const engine = path.join(folder,'resources/native/linkdesk.node')
const info = JSON.parse(fs.readFileSync(path.join(folder,'resources/native/module.json')))
assert.equal(info.sha256,createHash('sha256').update(fs.readFileSync(engine)).digest('hex'))
assert.equal(info.version,version)
assert.equal(info.target,'x86_64-pc-windows-msvc')
assert.equal(require(engine).version(),version)
// Exercise the installer's own temporary extraction path without installing.
execFileSync(path.join(dist,setup), ['--verify'], { windowsHide:true, timeout:120000 })
console.log('PASS', local ? 'local build without update manifest' : 'signed update manifest',
  'and checksums, setup extraction, application code, embedded Rust module, viewer and extras')
