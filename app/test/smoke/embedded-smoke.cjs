// Run with Node or the Electron Node host. Only loopback fixtures. The
// synthetic targets are never connected, so this also checks lazy startup.
const fs = require('node:fs')
const assert = require('node:assert/strict')
const path = require('node:path')
const { test } = require('node:test')
const child = require('node:child_process')
const { version } = require('../../package.json')
const base = path.resolve(__dirname,'../..')
const release = process.argv.includes('--package')
const dist = path.join(base, 'dist', process.argv.includes('--local') ? 'local' : '')
const resources = release ? path.join(dist,'LinkDesk-v' + version,'resources') : null
const root = release ? path.join(resources,'app') : base
const { runtime, loadModule } = require(path.join(root,'electron/main/connection/runtime.cjs'))
const { startGateway } = require(path.join(root,'electron/main/connection/gateway.cjs'))
const synthetic = () => ({ mode:'vnc', host:'127.0.0.1', port:5900, name:'Loopback', password:'' })

test('embedded sessions run without child processes and serve the compiled frontend', async t => {
  for (const method of ['exec','execFile','spawn','execSync','execFileSync','spawnSync','fork']) {
    t.mock.method(child,method,() => assert.fail('unexpected child process: ' + method))
  }
  const native = await loadModule(runtime(process.platform,process.arch),resources)
  assert.equal(native.version(),version)
  for (const method of ['takeOffer','dropAt','write','receive','close']) {
    assert.equal(typeof native.FileCopy.prototype[method],'function')
  }
  for (const method of ['openFileCopy','clipboardFiles','clipboardVersion','writeClipboardFiles']) {
    assert.equal(typeof native.Gateway.prototype[method],'function')
  }
  if (release) {
    assert.ok(!fs.existsSync(path.join(resources,'client')))
    assert.ok(!fs.existsSync(path.join(resources,'gateway')))
  }
  const first = await startGateway(native,synthetic())
  t.after(() => first.stop())
  const second = await startGateway(native,synthetic())
  t.after(() => second.stop())
  assert.notEqual(first.origin,second.origin)
  // With no attached viewer, the gateway cannot grant a file transfer.
  assert.equal(await first.fileClipboard.clipboardFiles(Date.now()),null)
  assert.equal(first.fileClipboard.writeClipboardFiles(0,[]),false)
  assert.equal(await first.openFileCopy(1,true),null)
  assert.equal(await second.openFileCopy(1,false),null)
  const firstCookie = first.takeCookie(), secondCookie = second.takeCookie()
  assert.ok(firstCookie && secondCookie && firstCookie !== secondCookie)
  const page = await fetch(first.origin)
  assert.equal(page.status,200)
  assert.equal(page.headers.get('cross-origin-opener-policy'),'same-origin')
  assert.equal(page.headers.get('cross-origin-embedder-policy'),'require-corp')
  const html = await page.text()
  const asset = html.match(/src="\.\/(assets\/index-[\w-]+\.js)"/)?.[1]
  assert.ok(asset)
  const response = await fetch(first.origin + '/' + asset)
  const js = Buffer.from(await response.arrayBuffer())
  assert.equal(response.status,200)
  assert.ok(js.includes('linkdesk:command'))
  assert.ok(js.includes(require('../../../contracts/viewer.ts').bridgeVersion))
  if (process.argv.includes('--compare')) {
    assert.ok(js.equals(fs.readFileSync(path.resolve(base,'../zdesk/frontend/dist',asset))))
  }
  await Promise.all([first.stop(),first.stop()])
  assert.equal(await first.closed,true)
  await assert.rejects(fetch(first.origin,{signal:AbortSignal.timeout(2000)}))
  assert.equal((await fetch(second.origin + '/display/2')).status,200)
  await second.stop()
  assert.equal(await second.closed,true)
})
