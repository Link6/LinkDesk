const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { transfers, transferSession } = require('../../electron/main/files/transfer.ts')
const { descriptors, clearClipboardStages } = require('../../electron/main/files/remote-files.ts')
const { accepts } = require('../../electron/main/ipc/requests.ts')

function list(...items) {
  const data = Buffer.alloc(4 + items.length*592)
  data.writeUInt32LE(items.length)
  items.forEach(([name,size,attr=0],i) => {
    const item = data.subarray(4+i*592)
    item.writeUInt32LE(size == null ? 4 : 68)
    item.writeUInt32LE(attr,36)
    item.writeUInt32LE(size ?? 0,68)
    item.write(name,72,'utf16le')
  })
  return data
}

function fixture(t, selection, open, protocol='rdp') {
  const state = transferSession({name:'test',host:'test.invalid',mode:protocol},undefined,async()=>{})
  const progress = [], writes = []
  const win = {isDestroyed:()=>false,isFocused:()=>true,webContents:{send:(_,data)=>progress.push(data)}}
  let version = 8, mode = 'auto', current = true
  const host = {
    clipboardVersion:()=>version,
    finderSelection:async()=>null,
    clipboardFiles:async since => {
      assert.ok(mode === 'auto' ? since > 0 : since === 0)
      return {current:()=>current, descriptors:()=>null, urls:()=>null, ...selection}
    },
  }
  let render, controller, done, cache
  const offer = async (v,count,control,download,finish)=>{
    assert.equal(v,version)
    assert.ok(count>0)
    render=download
    controller=control
    done=finish
    cache=null
    return ++version
  }
  function paste() {
    cache ??= render().then(files=>{
      controller.signal.throwIfAborted()
      writes.push(files)
      done(++version)
      return files
    })
    return cache
  }
  const clipboard = {read:async()=>[{
    types:['text/uri-list'], getType:async()=>new Blob([writes[0].map(p=>pathToFileURL(p).href).join('\n')])
  }]}
  const manager = transfers(win,state,{clipboard},undefined,{host,open,mode:()=>mode,offer})
  const copy = async () => manager.action({type:'copyRemote',...await manager.inspectRemote()})
  t.after(clearClipboardStages)
  return { manager,copy,paste,writes,progress,win,host,clipboard,
    render:()=>render(), owner:()=>controller, confirm:v=>done(v),
    setMode(m){mode=m}, local(){version++}, remote(){current=false} }
}

test('RDP retrieves sizes and short ranges by descriptor index and publishes a completed tree',async t=>{
  const calls = []
  const f = fixture(t,{
    descriptors:()=>list(['项目',null,16],['项目\\猫.txt',null],['空文件',0],['项目\\空目录',null,16]),
    async readFile(i,off,len) {
      calls.push([i,off,len])
      if (!len) { const size = Buffer.alloc(8); size.writeBigUInt64LE(4n); return size }
      return Buffer.from('data').subarray(off,off+2)
    }
  })
  const token = await f.manager.inspectRemote()
  assert.ok(token.token)
  f.win.isFocused = ()=>false // switched to Explorer while waiting
  assert.match((await f.manager.action({type:'copyRemote',...token})).message,/2 项/)
  assert.deepEqual(calls,[])
  assert.deepEqual(f.writes,[])
  assert.deepEqual(f.progress,[])
  assert.equal(f.manager.busy(),false)
  await Promise.all([f.paste(),f.paste()])
  await f.paste()
  assert.deepEqual(calls,[[1,0,0],[1,0,4],[1,2,2]])
  assert.equal(f.writes.length,1)
  const [folder,empty] = f.writes[0]
  assert.equal(await fs.readFile(path.join(folder,'猫.txt'),'utf8'),'data')
  assert.deepEqual(await fs.readdir(path.join(folder,'空目录')),[])
  assert.equal((await fs.stat(empty)).size,0)
  assert.equal(f.progress.filter(x=>typeof x==='object').at(-1).batchTotal,4)
  assert.deepEqual(await f.manager.action({type:'copyRemote',...token}),{})
  if (['win32','darwin'].includes(process.platform)) assert.deepEqual(await f.manager.inspectPaste(),{})
  await clearClipboardStages()
  await assert.rejects(fs.stat(folder),{code:'ENOENT'})
})

test('only validated relative file descriptors reach local storage',()=>{
  for (const name of ['','..','C:\\file','test:ads','CON.txt','dir\\..\\x','a/../b','\\\\host\\file','x.','x ']) {
    assert.throws(()=>descriptors(list([name,1])))
  }
  assert.throws(()=>descriptors(list(['file',1,0x400])))
  assert.throws(()=>descriptors(list(['file',1],['FILE',2])))
  assert.throws(()=>descriptors(list(['file',1]).subarray(0,-1)))
  assert.equal(accepts('viewer-files',[{type:'copyRemote',files:['/tmp/file']}]),false)
  assert.equal(accepts('viewer-files',[{type:'copyRemote',token:'abc'}]),false)
})

test('newer clipboard data, disabled sync, cancellation and corrupt blocks never publish partial files',async t=>{
  for (const action of ['remote','local','disable','cancel','empty','overflow','failure']) {
    const f = fixture(t,{
      descriptors:()=>list(['first',0],['second',1]),
      async readFile() {
        if (action === 'remote') f.remote()
        if (action === 'local') f.local()
        if (action === 'disable') f.setMode('off')
        if (action === 'cancel') f.manager.cancel()
        if (action === 'failure') return null
        return Buffer.alloc(action === 'empty' ? 0 : action === 'overflow' ? 2 : 1)
      }
    })
    await f.copy()
    await assert.rejects(f.paste())
    assert.deepEqual(f.writes,[])
    assert.equal(f.manager.busy(),false)
  }
})

test('automatic copy requires focused input and a fresh selection, manual retrieval observes clipboard settings',async t=>{
  const f = fixture(t,{descriptors:()=>list(['empty.txt',0])})
  f.win.isFocused = ()=>false
  assert.deepEqual(await f.manager.inspectRemote(),{})
  f.win.isFocused = ()=>true
  f.setMode('off')
  assert.deepEqual(await f.manager.inspectRemote(),{})
  await assert.rejects(f.manager.action({type:'copyRemote'}),/无法接收/)
  f.setMode('manual')
  assert.deepEqual(await f.manager.inspectRemote(),{})
  await f.manager.action({type:'copyRemote'})
  assert.deepEqual(f.writes,[])
  await f.paste()
  assert.equal(f.writes.length,1)
  f.setMode('auto')
  f.host.clipboardFiles = async()=>null
  assert.deepEqual(await f.manager.inspectRemote(),{})
})

function packet(command,body) {
  const header = Buffer.alloc(14)
  header[0]=0x22
  header.writeUInt32BE(8+body.length,2)
  header.writeUInt16BE(1,6)
  header.writeUInt16BE(command,8)
  return Buffer.concat([header,body])
}

test('Mac connection records a baseline without copying, manual retrieval requests a fresh list',async t=>{
  const f = fixture(t,{},assert.fail,'ard')
  const reads = []
  f.host.clipboardFiles = async since => { reads.push(since); return null }
  f.manager.primeRemote()
  const pressed = Date.now()
  assert.deepEqual(await f.manager.inspectRemote(pressed,true),{})
  f.setMode('manual')
  f.manager.primeRemote()
  await assert.rejects(f.manager.action({type:'copyRemote'}),/访达文件名和完整路径/)
  assert.deepEqual(reads,[0,pressed,0])
  assert.deepEqual(f.writes,[])
})

test('Finder can replace exactly its own synced filename, never a newer local copy',async t=>{
  for (const text of ['猫.txt','unrelated','']) {
    const f=fixture(t,{},assert.fail,'ard')
    const pressed=Date.now()
    f.host.clipboardFiles=async()=>{f.local(); return null}
    f.host.finderSelection=async since=>{
      assert.equal(since,pressed)
      return {current:()=>true,urls:()=>['file:///tmp/%E7%8C%AB.txt']}
    }
    f.clipboard.readText=async()=>text
    assert.equal(!!(await f.manager.inspectRemote(pressed)).token,text==='猫.txt')
  }
})

test('a Finder filename may arrive during pathname lookup, but a second change cancels it',async t=>{
  for (const when of ['during','twice','reading','blur']) {
    const f=fixture(t,{},assert.fail,'ard')
    f.host.clipboardFiles=async()=>{
      if (when==='twice') f.local()
      if (when==='blur') f.win.isFocused=()=>false
      return null
    }
    f.host.finderSelection=async()=>{
      assert.notEqual(when,'blur')
      f.local()
      return {current:()=>true,urls:()=>['file:///tmp/test.txt']}
    }
    f.clipboard.readText=async()=>{
      if (when==='reading') f.local()
      return 'test.txt'
    }
    assert.equal(!!(await f.manager.inspectRemote()).token,when==='during')
  }
})

test('only a live clipboard owner can complete a download after the files arrive',async t=>{
  for (const how of ['exit','cancel','changed','ack']) {
    const f=fixture(t,{descriptors:()=>list(['empty',0])})
    await f.copy()
    const version=f.host.clipboardVersion()
    await f.render()
    assert.equal(f.manager.busy(),true)
    assert.equal(f.progress.some(s=>typeof s==='string' && s.startsWith('已接收')),false)
    if (how==='exit') f.owner().abort()
    if (how==='cancel') f.manager.cancel()
    if (how==='changed') f.local()
    f.confirm(version)
    assert.equal(f.manager.busy(),false)
    const messages=f.progress.filter(x=>typeof x==='string' && x)
    assert.equal(messages.length,1)
    assert.equal(messages[0].startsWith('已接收'),how==='ack')
  }
})

test('a second offer retires its predecessor only after the clipboard changes owner',async t=>{
  const f=fixture(t,{descriptors:()=>list(['empty',0])})
  await f.copy()
  const previous=f.owner()
  const version=f.host.clipboardVersion()
  let retiredAt
  previous.signal.addEventListener('abort',()=>{retiredAt=f.host.clipboardVersion()})
  await f.copy()
  assert.equal(retiredAt,version+1)
  await f.paste()
  assert.equal(f.writes.length,1)
})

test('Mac context menu copy reuses FileCopy and preserves multiple URLs after switching windows',async t=>{
  const requests = []
  const f = fixture(t,{urls:()=>['file:///tmp/%E7%8C%AB','file:///tmp/test%231']},async (id,upload,clipboard)=>{
    assert.ok(id && !upload && clipboard)
    const frames = []
    return {
      async write(command,body) {
        assert.equal(command,1)
        const source = body.subarray(10,-1).toString()
        requests.push(source)
        const name = Buffer.from(path.posix.basename(source))
        const item = Buffer.alloc(104+name.length)
        item[0]=1
        item.writeUInt16BE(name.length,100)
        name.copy(item,104)
        frames.push(packet(100,Buffer.alloc(52)),packet(101,item),packet(104,Buffer.alloc(4)))
      },
      receive:async()=>frames.shift(),close(){}
    }
  },'ard-high-performance')
  const token = await f.manager.inspectRemote(Date.now(),true)
  assert.ok(token.token)
  f.win.isFocused = ()=>false
  await f.manager.action({type:'copyRemote',...token})
  assert.deepEqual(requests,[])
  assert.deepEqual(f.progress,[])
  assert.deepEqual(f.writes,[])
  assert.equal(f.manager.busy(),false)
  await f.paste()
  await f.paste()
  assert.deepEqual(requests,['/tmp/猫','/tmp/test#1'])
  assert.deepEqual(f.writes[0].map(p=>path.basename(p)),['猫','test#1'])
})

test('cancel interrupts a stalled file request without waiting for the server timeout',async t=>{
  const started = Promise.withResolvers()
  const f = fixture(t,{
    descriptors:()=>list(['waiting',1]),
    readFile(){ started.resolve(); return new Promise(()=>{}) }
  })
  await f.copy()
  const job = f.paste()
  await started.promise
  f.manager.cancel()
  await assert.rejects(job)
  assert.equal(f.manager.busy(),false)
  assert.deepEqual(f.writes,[])
})

test('Mac copy keeps the old local selection and the downloaded files out of the send dialog',async t=>{
  const f = fixture(t,{},undefined,'ard')
  const pending = Promise.withResolvers()
  const pressed = Date.now()-25
  f.host.clipboardFiles = since => {
    assert.equal(since,pressed)
    return pending.promise
  }
  const copy = f.manager.inspectRemote(pressed)
  // The clipboard reader would throw here. No local inspection while fetching.
  assert.deepEqual(await f.manager.inspectPaste(),{})
  pending.resolve(null)
  assert.deepEqual(await copy,{})
  assert.deepEqual(await f.manager.inspectPaste(),{})
  assert.deepEqual(await f.manager.action({type:'paste',token:'before-copy'}),{})
  assert.deepEqual(await f.manager.inspectRemote(pressed-5000),{})
})

test('an abandoned copy cannot read file contents or start a job',async t=>{
  for(const how of ['local','remote','off','cancel','closed']){
    let reads=0
    const f=fixture(t,{descriptors:()=>list(['file',1]),readFile(){reads++;return Buffer.from([1])}})
    await f.copy()
    if(how==='local') f.local()
    if(how==='remote') f.remote()
    if(how==='off') f.setMode('off')
    if(how==='cancel') f.manager.cancel()
    if(how==='closed') f.win.isDestroyed=()=>true
    await assert.rejects(f.paste())
    assert.equal(reads,0)
    assert.deepEqual(f.progress,[])
    assert.deepEqual(f.writes,[])
  }
})
