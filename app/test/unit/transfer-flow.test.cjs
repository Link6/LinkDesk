const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { transferSession, transfers } = require('../../electron/main/files/transfer.ts')
const { openStore, profile, remember, saveProfile, transferSettings } = require('../../electron/main/storage/profiles.cjs')

const device = profile({ name:'测试电脑', host:'fixture.invalid', port:5900, mode:'ard', username:'viewer' })
const pin = 'SHA256:' + 'A'.repeat(43)
const password = 'fixture-only-file-password'
const sftp = { method:'sftp', username:'files', port:2222, directory:'Desktop' }

// All I/O is confined to this test's temporary directory. Electron, clipboard,
// key storage and SFTP are injected, including on failure paths.
async function fixture(t, prefs, mode = device.mode) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'linkdesk-flow-'))
  t.after(() => fs.rm(root, {recursive:true, force:true}))
  const folder = path.join(root,'shared')
  const first = path.join(root,'文 档 #1.txt')
  const second = path.join(root,'second.bin')
  const settings = path.join(root,'devices.json')
  await fs.mkdir(folder)
  await fs.writeFile(first,'first')
  await fs.writeFile(second,'second')
  const store = await openStore(settings)
  const saved = [], opens = [], prompts = [], questions = [], progress = [], uploaded = []
  const state = transferSession({...device,mode},prefs,async next => {
    saved.push(structuredClone(next))
    await store.change(() => ({recent:[{...device,transfer:transferSettings(next)}]}))
  })
  t.after(() => state.close())
  const win = { isDestroyed:() => false, webContents:{ send(channel, data) {
    assert.equal(channel,'file-progress')
    progress.push(data)
  }}}
  const options = {
    selection:[first], clipboard:[], choice:{ method:'shared',folder },
    accept:true, key:pin, reads:0, decrypts:0
  }
  const api = {
    dialog:{
      async showOpenDialog(_win, details) {
        opens.push(details)
        return { canceled:options.selection === null, filePaths:options.selection ?? [] }
      },
      async showMessageBox(_win, details) {
        questions.push(details)
        return { response:options.accept ? 1 : 0 }
      }
    },
    clipboard:{
      async read() {
        options.reads++
        if (!options.clipboard.length) return [{ types:['text/plain'] }]
        const list = options.clipboard.map(file => pathToFileURL(file).href).join('\r\n')
        return [{ types:['text/uri-list'], getType:async () => new Blob([list]) }]
      }
    },
    safeStorage:{
      async isAsyncEncryptionAvailable() { return true },
      async encryptStringAsync(value) {
        assert.equal(value,password)
        return Buffer.from('fixture-only-sealed')
      },
      async decryptStringAsync(bytes) {
        options.decrypts++
        assert.equal(bytes.toString(),'fixture-only-sealed')
        return { result:password }
      }
    },
    async promptFiles(_win, details) {
      prompts.push(details)
      return options.choice && { ...options.choice }
    },
    async uploadFiles({host, username, port, password:login, directory, files, confirmHost}) {
      if (!await confirmHost(options.key)) throw Error('fixture rejected file service')
      assert.equal(login,password)
      uploaded.push({host,username,port,directory,files})
      return { names:files.map(file => path.basename(file)) }
    }
  }
  const flow = transfers(win,state,api)
  return { first, second, folder, settings, flow, state, options, api, win,
    saved, opens, prompts, questions, progress, uploaded }
}

test('send opens only a multi-file picker before asking for a destination', async t => {
  const f = await fixture(t)
  f.options.selection = [f.first,f.second]
  const result = await f.flow.action({type:'send'})
  assert.deepEqual(f.opens.map(o => o.properties), [['openFile','multiSelections']])
  assert.equal(f.prompts.length,1)
  assert.equal(f.prompts[0].method,'sftp')
  assert.equal(f.prompts[0].host,device.host)
  assert.deepEqual(f.prompts[0].files,[path.basename(f.first),path.basename(f.second)])
  assert.equal(f.prompts[0].bytes,11)
  assert.match(result.message,/已复制到共享目录/)
  assert.deepEqual(f.saved,[{folder:f.folder,method:'shared'}])
  assert.equal(await fs.readFile(path.join(f.folder,path.basename(f.first)),'utf8'),'first')
  assert.equal(await fs.readFile(path.join(f.folder,path.basename(f.second)),'utf8'),'second')
  assert.equal(f.progress.at(-1).count,2)
  assert.equal(f.progress.at(-1).bytes,6)
  assert.ok(f.progress.every(report=>report.batchTotal===11))
  await f.flow.action({type:'drop', files:[f.second]})
  assert.equal(f.prompts[1].folder,f.folder)
  assert.equal(f.prompts[1].method,'shared')
  assert.equal(f.opens.length,1)
  assert.equal(await fs.readFile(path.join(f.folder,'second (1).bin'),'utf8'),'second')
})

test('cancelling either dialog and dropping a directory never start transfers', async t => {
  const f = await fixture(t)
  f.options.selection = null
  await f.flow.action({ type:'send' })
  assert.equal(f.prompts.length,0)
  f.options.selection = [f.first]
  f.options.choice = null
  await f.flow.action({ type:'send' })
  assert.equal(f.prompts.length,1)
  await assert.rejects(f.flow.action({type:'drop', files:[f.first,f.folder]}),/文件夹/)
  assert.equal(f.prompts.length,1)
  assert.deepEqual(await fs.readdir(f.folder),[])
  assert.equal(f.saved.length + f.progress.length + f.uploaded.length,0)
  assert.equal(f.flow.busy(),false)
})

test('a paste token is single-use, captures the files before confirmation and never exposes paths', async t => {
  const f = await fixture(t,undefined,'vnc')
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    const files = require('../../electron/main/files/clipboard-files.cjs')
    const original = files.readClipboardFiles
    t.mock.method(files,'readClipboardFiles',clipboard => original(clipboard,'darwin'))
  }
  assert.deepEqual(await f.flow.inspectPaste(),{})
  f.options.clipboard = [f.first]
  const snapshot = await f.flow.inspectPaste()
  assert.deepEqual(Object.keys(snapshot),['token'])
  assert.ok(snapshot.token && !snapshot.token.includes(path.basename(f.first)))
  f.options.clipboard = [f.second]
  await f.flow.action({type:'paste',token:snapshot.token})
  assert.deepEqual(await fs.readdir(f.folder),[path.basename(f.first)])
  await assert.rejects(f.flow.action({type:'paste',token:snapshot.token}),/复制/)
  assert.equal(f.options.reads,2)
  await f.flow.action({type:'paste'})
  assert.deepEqual(f.prompts[1].files,[path.basename(f.second)])
  assert.equal(f.opens.length,0)
  const cancelled = await f.flow.inspectPaste()
  f.flow.cancel()
  await assert.rejects(f.flow.action({type:'paste',token:cancelled.token}),/复制/)
  assert.equal(f.prompts.length,2)
})

test('shared session blocks concurrent sends and cancellation releases the second display', async t => {
  const f = await fixture(t)
  const entered = Promise.withResolvers()
  const choice = Promise.withResolvers()
  f.api.promptFiles = async () => { entered.resolve(); return choice.promise }
  const second = transfers(f.win,f.state,f.api)
  const first = f.flow.action({type:'send'})
  await entered.promise
  await assert.rejects(second.action({type:'send'}),/正在传输/)
  f.flow.cancel()
  choice.resolve(f.options.choice)
  assert.match((await first).message,/已取消/)
  assert.equal(f.state.busy,false)
  assert.deepEqual(await fs.readdir(f.folder),[])
})

test('gateway exit lets a retained copy finish without saving stale settings or accepting new jobs', async t => {
  const f = await fixture(t)
  const entered = Promise.withResolvers()
  const choice = Promise.withResolvers()
  f.api.promptFiles = async () => { entered.resolve(); return choice.promise }
  const current = f.flow.action({type:'send'})
  await entered.promise
  f.state.retire()
  choice.resolve(f.options.choice)
  assert.match((await current).message, /已复制到共享目录/)
  assert.equal(await fs.readFile(path.join(f.folder, path.basename(f.first)), 'utf8'), 'first')
  assert.equal(f.saved.length, 0)
  assert.equal(f.state.closed, true)
  await assert.rejects(f.flow.action({type:'send'}), /结束/)
})

test('SFTP confirms once, reuses only the encrypted session cache and persists only destination settings', async t => {
  const f = await fixture(t)
  f.options.choice = { ...sftp, password, remember:true }
  const sent = await f.flow.action({type:'send'})
  assert.equal(f.questions.length,1)
  assert.ok(f.questions[0].detail.includes(pin))
  assert.equal(f.questions[0].defaultId,0)
  assert.equal(sent.cached,true)
  assert.deepEqual(f.uploaded,[{host:device.host,username:'files',port:2222,directory:'Desktop',files:[f.first]}])
  const expected = { ...sftp, fingerprint:pin }
  assert.deepEqual(f.saved,[expected])
  const cache = f.state.cache
  assert.equal(cache.toString(),'fixture-only-sealed')
  f.options.choice = { ...sftp, password:'', remember:true }
  const second = transfers(f.win,f.state,f.api)
  await second.action({type:'drop',files:[f.second]})
  assert.equal(f.questions.length,1)
  assert.equal(f.options.decrypts,1)
  assert.equal(f.prompts[1].cached,true)
  assert.ok(cache.every(byte => byte === 0))
  assert.equal(f.uploaded.length,2)
  const disk = await fs.readFile(f.settings,'utf8')
  assert.deepEqual(JSON.parse(disk).recent[0].transfer,expected)
  assert.doesNotMatch(disk,/password|fixture-only|cache|文 档|second\.bin/i)
  const next = f.state.cache
  f.state.close()
  assert.ok(next.every(byte => byte === 0))
  assert.equal(second.summary().cached,false)
  await assert.rejects(second.action({type:'send'}),/结束/)
})

test('declined or changed host key never completes upload, saves settings or leaves a cached password', async t => {
  const f = await fixture(t)
  f.options.choice = { ...sftp, password, remember:true }
  f.options.accept = false
  assert.match((await f.flow.action({type:'send'})).message,/取消/)
  assert.equal(f.saved.length + f.uploaded.length,0)
  assert.equal(f.flow.summary().cached,false)
  f.options.accept = true
  await f.flow.action({type:'send'})
  f.options.key = 'SHA256:' + 'B'.repeat(43)
  f.options.choice.password = ''
  await assert.rejects(f.flow.action({type:'send'}),/指纹已变更/)
  assert.equal(f.questions.length,2)
  assert.equal(f.saved.length,1)
  assert.equal(f.uploaded.length,1)
  assert.equal(f.state.prefs.fingerprint,pin)
  assert.equal(f.flow.summary().cached,false)
})

test('an arbitrary library error carrying an application code cannot expose its message', async t => {
  const f = await fixture(t)
  f.options.choice = { ...sftp, password, remember:true }
  f.api.uploadFiles = async () => { throw Object.assign(Error('private server detail'), {code:'AUTH_FAILED'}) }
  await assert.rejects(f.flow.action({type:'send'}), /^Error: 文件操作失败，请检查目录权限、空间和网络连接。$/)
  assert.equal(f.flow.summary().cached, false)
})

test('changed SFTP port or account cannot reuse a password, and forget wipes the cached bytes', async t => {
  const f = await fixture(t)
  f.options.choice = { ...sftp,password,remember:true }
  await f.flow.action({type:'send'})
  for (const edit of [{username:'other'},{port:22}]) {
    f.options.choice = { ...sftp,...edit,password:'',remember:true }
    await assert.rejects(f.flow.action({type:'send'}),/密码/)
  }
  assert.equal(f.options.decrypts,0)
  assert.equal(f.uploaded.length,1)
  const cache = f.state.cache
  await f.flow.action({type:'forget'})
  assert.ok(cache.every(byte => byte === 0))
  assert.equal(f.flow.summary().cached,false)
})

test('editing the remote target drops both shared folder and SFTP identity even if the editor echoes old data', () => {
  const transfer = { ...sftp, fingerprint:pin, folder:os.tmpdir() }
  const old = profile({ ...device, transfer, id:'same-row' })
  for (const update of [remember,saveProfile]) {
    const renamed = update([old],{ ...old,name:'新名称' })[0]
    assert.deepEqual(renamed.transfer,transfer)
    for (const edit of [{host:'changed.invalid'},{port:5901},{mode:'rdp'},{username:'changed'}]) {
      const changed = update([old],{...old,...edit})[0]
      assert.equal(changed.id,old.id)
      assert.equal(changed.transfer,undefined)
    }
    assert.equal(update([],{...old})[0].transfer,undefined)
  }
})
