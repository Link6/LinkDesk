const root = require('../electron/root.cjs')
// One source tree for the Rust engine, embedded React/Wasm client, and N-API
// binding. Cargo's zdesk build script builds the frontend unless CI supplies
// ZDESK_PREBUILT_FRONTEND with the already built matching client.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { bridgeVersion } = require('../../contracts/viewer.ts')
const { version } = require('../package.json')
const { runtime, nativeDirectory } = require('../electron/main/connection/runtime.cjs')

function buildNative(target) {
  const source = path.resolve(root,'../zdesk')
  const cross = target.platform !== process.platform || target.arch !== process.arch
  const args = ['build','--locked','--profile','desktop','-p','linkdesk-node']
  if (cross) args.push('--target',target.triple)
  const env = { ...process.env }
  // Let Cargo track its standard output directory for each target.
  delete env.CARGO_BUILD_TARGET
  // Do not publish the developer's home directory in Rust panic locations
  // or use an absolute build-machine path as the Mach-O install name.
  const flagsKey = 'CARGO_TARGET_' + target.triple.toUpperCase().replaceAll('-','_') + '_RUSTFLAGS'
  const flags = env.CARGO_ENCODED_RUSTFLAGS?.split('\x1f') ??
    (env.RUSTFLAGS ?? env[flagsKey] ?? '').split(/\s+/).filter(Boolean)
  if (env.CARGO_HOME) flags.push('--remap-path-prefix=' + env.CARGO_HOME + '=cargo')
  flags.push('--remap-path-prefix=' + source + '=zdesk')
  // The frontend build runs a separate Cargo process with its own target
  // features. Leave the threaded decoder's .cargo/config.toml flags intact.
  if (!/\s/.test(source)) {
    const wasm = 'CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS'
    env[wasm] = [env[wasm], '--remap-path-prefix=' + source + '=zdesk'].filter(Boolean).join(' ')
  }
  if (target.platform === 'darwin') flags.push('-C','link-arg=-Wl,-install_name,@rpath/linkdesk.node')
  env.CARGO_ENCODED_RUSTFLAGS = flags.join('\x1f')
  const manifest = fs.readFileSync(path.join(source,'crates/linkdesk-node/Cargo.toml'),'utf8')
  if (!manifest.includes('version = "' + version + '"')) throw Error('Native module version mismatch')
  execFileSync('cargo',args,{cwd:source,env,windowsHide:true,stdio:'inherit'})
  const output = path.resolve(source, env.CARGO_TARGET_DIR || 'target', cross ? target.triple : '', 'desktop', target.library)
  const bytes = fs.readFileSync(output)
  if (!bytes.includes(bridgeVersion)) throw Error('Embedded viewer protocol mismatch. Rebuild the zdesk frontend.')
  const info = { version, target:target.triple, sha256:createHash('sha256').update(bytes).digest('hex') }
  const dir = nativeDirectory(target)
  fs.mkdirSync(dir,{recursive:true})
  fs.writeFileSync(path.join(dir,'linkdesk.node'),bytes,{mode:0o755})
  fs.writeFileSync(path.join(dir,'module.json'),JSON.stringify(info) + '\n')
  console.log('Embedded LinkDesk engine',info)
}
function stageNative(resources,target) {
  const source = nativeDirectory(target)
  const destination = nativeDirectory(target,resources)
  fs.mkdirSync(destination,{recursive:true})
  const bytes = fs.readFileSync(path.join(source,'linkdesk.node'))
  const receipt = fs.readFileSync(path.join(source,'module.json'))
  const info = JSON.parse(receipt)
  if (!bytes.includes(bridgeVersion) || info.target !== target.triple || info.version !== version ||
      info.sha256 !== createHash('sha256').update(bytes).digest('hex')) throw Error('Native build receipt mismatch')
  fs.writeFileSync(path.join(destination,'linkdesk.node'),bytes,{mode:0o755})
  fs.writeFileSync(path.join(destination,'module.json'),receipt)
  fs.copyFileSync(path.join(root,'LICENSE.zdesk'),path.join(destination,'LICENSE.zdesk'))
}
if (require.main === module) buildNative(runtime(process.platform,process.arch))
module.exports = { buildNative, stageNative }
