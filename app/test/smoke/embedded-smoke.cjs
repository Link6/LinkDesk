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

// Only a disposable hosted Windows runner may replace its OS clipboard.
// Verify CF_HDROP from another process after the native owner window is gone.
test('Windows reads the packaged clipboard selection as real files', {
  skip:process.platform !== 'win32' || !release || process.env.RUNNER_ENVIRONMENT !== 'github-hosted'
},async t=>{
  const native = await loadModule(runtime(process.platform,process.arch),resources)
  const gateway = await startGateway(native,synthetic())
  t.after(()=>gateway.stop())
  const folder = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'LinkDesk-test-'))
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}))
  const files = ['中文 #1.txt','second.txt'].map(name=>path.join(folder,name))
  files.forEach((file,i)=>fs.writeFileSync(file,'sample-'+i))
  const host = gateway.fileClipboard
  const version = host.clipboardVersion()
  assert.ok(host.writeClipboardFiles(version,files))
  assert.equal(host.writeClipboardFiles(version,files.slice(1)),false)
  const read = child.execFileSync('powershell.exe',['-NoProfile','-STA','-NonInteractive','-Command',`
    Add-Type -AssemblyName System.Windows.Forms
    $items = [Windows.Forms.Clipboard]::GetFileDropList()
    if ($items.Count -ne 2) { exit 1 }
    foreach ($file in $items) { [IO.File]::ReadAllText($file) }
  `],{encoding:'utf8',timeout:15000})
  assert.deepEqual(read.trim().split(/\r?\n/),['sample-0','sample-1'])
})

// Ask for the format, then make a real data request from another process.
// A synchronous child call here would block the render callback itself.
test('Windows delays file reads until the shell requests CF_HDROP', {
  skip:process.platform !== 'win32' || !release || process.env.RUNNER_ENVIRONMENT !== 'github-hosted'
},async t=>{
  const native = await loadModule(runtime(process.platform,process.arch),resources)
  const gateway = await startGateway(native,synthetic())
  const {clipboardOwner} = require(path.join(root,'electron/main/files/deferred-files.ts'))
  const folder = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'LinkDesk-delay-'))
  const files = ['文件 #1.txt','second.txt'].map(name=>path.join(folder,name))
  const control = new AbortController()
  t.after(async()=>{
    await read('[Windows.Forms.Clipboard]::Clear()').catch(()=>{})
    control.abort()
    await gateway.stop()
    fs.rmSync(folder,{recursive:true,force:true})
  })
  const read = code=>require('node:util').promisify(child.execFile)('powershell.exe',
    ['-NoProfile','-STA','-NonInteractive','-Command','Add-Type -AssemblyName System.Windows.Forms; '+code],
    {encoding:'utf8',timeout:20000})
  const host = gateway.fileClipboard
  let requests=0
  const rendered=Promise.withResolvers()
  const version=await clipboardOwner(true)(host.clipboardVersion(),2,control,async()=>{
    requests++
    assert.equal(host.clipboardVersion(),version)
    files.forEach((file,i)=>fs.writeFileSync(file,'lazy-'+i))
    return files
  },rendered.resolve)
  await read('if (![Windows.Forms.Clipboard]::ContainsFileDropList()) { exit 3 }')
  assert.equal(requests,0)
  assert.deepEqual(fs.readdirSync(folder),[])
  for(let n=0;n<2;n++) {
    const {stdout}=await read('foreach ($file in [Windows.Forms.Clipboard]::GetFileDropList()) { [IO.File]::ReadAllText($file) }')
    assert.deepEqual(stdout.trim().split(/\r?\n/),['lazy-0','lazy-1'])
    assert.equal(requests,1)
  }
  const timeout=setTimeout(()=>rendered.reject(Error('missing delayed clipboard confirmation')),5000)
  try { assert.equal(await rendered.promise,host.clipboardVersion()) } finally { clearTimeout(timeout) }
})
