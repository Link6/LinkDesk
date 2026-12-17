const root = require('../electron/root.cjs')
const fs = require('node:fs')
const path = require('node:path')
const { bundlePages, bundleViewer } = require('./build-ui.cjs')
const { stageNative } = require('./build-native.cjs')
const { dependencies } = require('../package.json')

// Both platforms ship the same app code and the same locally built client.
// Copy by allowlist into a fresh release directory, never from a workspace tree.
const runtimeFiles = [
  'package.json',
  'electron/root.cjs',
  'electron/main/connection/client.cjs',
  'electron/main/connection/discovery.cjs',
  'electron/main/connection/endpoint.ts',
  'electron/main/connection/engine.ts',
  'electron/main/connection/gateway.cjs',
  'electron/main/connection/network.cjs',
  'electron/main/connection/runtime.cjs',
  'electron/main/connection/tcp-health.cjs',
  'electron/main/files/clipboard-files.cjs',
  'electron/main/files/deferred-files.ts',
  'electron/main/files/remote-files.ts',
  'electron/main/files/file-dialog.cjs',
  'electron/main/files/sftp.cjs',
  'electron/main/files/transfer.ts',
  'electron/main/files/apple-copy.ts',
  'electron/main/files/windows-drag.ts',
  'electron/main/package.json',
  'electron/main/index.cjs',
  'electron/main/diagnostics.ts',
  'electron/main/application/session-manager.ts',
  'electron/main/application/device-operations.ts',
  'electron/main/application/connection-service.ts',
  'electron/main/application/device-service.ts',
  'electron/main/windows/window-manager.cjs',
  'electron/main/ipc/register.ts',
  'electron/main/ipc/replies.ts',
  'electron/main/ipc/requests.ts',
  'electron/main/ipc/values.ts',
  'electron/main/storage/profiles.cjs',
  'electron/main/storage/vault.cjs',
  'electron/main/updates/update-key.pem',
  'electron/main/updates/updates.cjs',
  'electron/main/updates/github.ts',
  'electron/main/updates/install.ts',
  'electron/main/updates/manager.ts',
  'electron/main/windows/window-placement.cjs',
  'electron/preload/file-dialog.cjs',
  'electron/preload/home.cjs',
  'frontend/assets/brand.svg',
  'frontend/file-dialog.html',
  'frontend/index.html',
  'frontend/styles/file-dialog.css',
  'frontend/styles/home.css',
  'shared/device-options.cjs',
  'shared/failure.cjs',
  'shared/input/input-tools.js',
  'shared/input/mac-keys.js',
  'shared/input/shortcuts.js'
]

function applicationFiles(platform) {
  return platform === 'win32'
    ? [...runtimeFiles, 'electron/main/windows/windows-modifiers.cjs']
    : runtimeFiles
}

function stageResources(resources, target) {
  const appDir = path.join(resources, 'app')
  fs.mkdirSync(appDir, { recursive: true })
  fs.copyFileSync(path.join(root, '..', 'LICENSE'), path.join(appDir, 'LICENSE'))
  for (const file of applicationFiles(target.platform)) {
    const dest = path.join(appDir, file)
    fs.mkdirSync(path.dirname(dest), { recursive:true })
    fs.copyFileSync(path.join(root, file), dest)
  }
  if (target.platform === 'win32') {
    require('../electron/main/windows/windows-modifiers.cjs').buildModifiers(appDir)
    require('../electron/main/files/windows-drag.ts').buildRemoteDrag(appDir)
    require('../electron/main/files/deferred-files.ts').buildClipboardOwner(appDir)
  } else {
    fs.copyFileSync(path.join(root,'.cache/mac/arm64/ClipboardOwner'),path.join(appDir,'ClipboardOwner'))
  }
  stageNative(resources,target)
  bundlePages(appDir)
  bundleViewer(appDir)
  const copied = new Set()
  function copyModule(name) {
    if (copied.has(name)) return
    const packageFile = path.join(root, 'node_modules', name, 'package.json')
    const destination = path.join(appDir, 'node_modules', name)
    // Only ship runtime JS, manifests and licenses. In particular, ssh2
    // contains test fixtures and an optional platform-specific build.
    fs.cpSync(path.dirname(packageFile), destination, { recursive: true, filter: file => {
      const relative = path.relative(path.dirname(packageFile),file)
      if (!relative) return true
      if (['test','tests','examples','.github','node_modules','build','bench','benchmark'].includes(relative.split(path.sep)[0])) return false
      if (name === 'ssh2' && !['lib','LICENSE','package.json'].includes(relative.split(path.sep)[0])) return false
      return !/\.(node|pem|exe|key)$/.test(file)
    } })
    copied.add(name)
    for (const dependency of Object.keys(require(packageFile).dependencies || {})) copyModule(dependency)
  }
  for (const name of Object.keys(dependencies)) copyModule(name)
}
module.exports = { applicationFiles, stageResources }
