const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createDeflate, deflateSync, constants } = require('node:zlib')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { offer, draggedItems, dropDirectory, listTree, upload, download, withCopy } =
  require('../../electron/main/files/apple-copy.ts')
const { transfers, transferSession } = require('../../electron/main/files/transfer.ts')

const point = { x:0.5,y:0.125 }
const signal = new AbortController().signal
const progress = () => {}
const word = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
const field = b => Buffer.concat([word(b.length),b])
function packet(cmd, body = Buffer.alloc(4)) {
  const head = Buffer.from([34,0,0,0,0,0,0,1,0,0,0,0,0,7])
  head.writeUInt32BE(body.length+8,2)
  head.writeUInt16BE(cmd,8)
  return Buffer.concat([head,body])
}
function drag({length,data}) {
  return Buffer.concat([word(0x20000000),word(7),word(length),field(data)])
}
const folder = Buffer.concat([word(0x1e000000),word(7),field(Buffer.from('/Users/test/桌面\0'))])
async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'LinkDesk-apple-'))
  t.after(() => fs.rm(dir,{recursive:true,force:true}))
  return dir
}

test('drag only advertises a file URL and refuses non-file or malformed offers', () => {
  const frame = drag(offer('文件 #1.txt'))
  assert.deepEqual(draggedItems(frame),[{path:'/文件 #1.txt',directory:false}])
  const raw = Buffer.concat([word(1),field(Buffer.from('public.utf8-plain-text')),word(0),word(0),field(Buffer.from('/foo'))])
  assert.deepEqual(draggedItems(drag({length:raw.length,data:deflateSync(raw)})),[])
  assert.throws(() => draggedItems(frame.subarray(0,-1)))
  frame.writeUInt32BE(0xffffffff,8)
  assert.throws(() => draggedItems(frame))
  for (const bad of ['..','CON','x:y','a\\b','a/b','x\0y']) assert.throws(() => offer(bad))
})

test('only an absolute Finder destination can start a copy',async () => {
  const port = { async dropAt(x,y,length,data) {
    assert.deepEqual({x,y},point)
    assert.deepEqual(draggedItems(drag({length,data})),[{path:'/abc',directory:false}])
  }, receive:async () => folder }
  assert.equal(await dropDirectory({signal,port},point,'abc'),'/Users/test/桌面')
  port.receive = async () => Buffer.concat([folder.subarray(0,8),field(Buffer.from('relative'))])
  await assert.rejects(dropDirectory({signal,port},point,'abc'))
})

test('drop through the main process and receive the stream back, including nested and empty items',async t => {
  const parent = await temp(t), source = path.join(parent,'文件夹')
  await fs.mkdir(path.join(source,'empty'),{recursive:true})
  await fs.mkdir(path.join(source,'nested'))
  await fs.writeFile(path.join(source,'zero'),Buffer.alloc(0))
  const bytes = Buffer.concat([Buffer.alloc(65536,3),Buffer.alloc(65536,4),Buffer.from('end')])
  await fs.writeFile(path.join(source,'nested','文件'),bytes)
  const packets = [], events = []
  let done, closed = false
  const status = new Promise(resolve => { done = resolve })
  const replies = [folder,packet(300),status]
  const port = {
    dropAt:async (x,y) => assert.deepEqual({x,y},point),
    write:async (cmd,data) => {
      events.push(cmd)
      if (cmd === 2) assert.equal(data.subarray(10,-1).toString(),'/Users/test/桌面')
      else packets.push(packet(cmd,data))
      if (cmd === 104) done(packet(200))
    },
    receive:async () => replies.shift(), close() { closed=true }
  }
  const state = transferSession({mode:'ard',name:'Mac',host:'test.invalid'},undefined,async () => {})
  const sent = [], received = []
  const win = {isDestroyed:()=>false,webContents:{send:(_,data)=>sent.push(data)}}
  const manager = transfers(win,state,{dialog:{showMessageBox:async () => ({response:1})}},
    {open:async (id,upload) => { assert.ok(id>0 && upload); return port }})
  const result = await manager.action({type:'drop',files:[source],point})
  assert.match(result.message,/已发送/)
  assert.ok(closed && !manager.busy())
  assert.equal(events.filter(c=>c===102).length,3)
  assert.equal(events.at(-1),104)
  const target = await temp(t)
  const receiver = { receive:async () => packets.shift(), write:async (c,b) => {
    assert.equal(c,1)
    assert.equal(b.readUInt32BE(),1)
    assert.equal(b.subarray(10,-1).toString(),'/Users/test/文件夹')
  }}
  const out = await download({port:receiver,signal,progress:data=>received.push(data)},'/Users/test/文件夹',target)
  assert.equal(sent[0].bytes,0)
  assert.ok(sent.every(e=>e.batchTotal===bytes.length))
  assert.ok(received.every(e=>e.batchTotal===bytes.length))
  assert.ok(sent.filter(e=>e.name!=='文件').every(e=>e.bytes===0))
  assert.equal(sent.filter(e=>e.name==='文件').at(-1).bytes,bytes.length)
  assert.equal(received[0].bytes,0)
  assert.equal(received.at(-1).bytes,bytes.length)
  assert.deepEqual(await fs.readdir(path.join(out,'empty')),[])
  assert.equal((await fs.stat(path.join(out,'zero'))).size,0)
  assert.deepEqual(await fs.readFile(path.join(out,'nested','文件')),bytes)
})

function incomingItem(name, kind, size, depth=0) {
  const bytes = Buffer.from(name)
  const item = Buffer.alloc(105+bytes.length)
  item[0]=kind
  item.writeBigUInt64BE(BigInt(size),42)
  item.writeUInt16BE(bytes.length,100)
  bytes.copy(item,104)
  item.writeUInt16BE(depth,92)
  return packet(101,item)
}
function incoming(name, kind, size, ...blocks) {
  const frames = [packet(100,Buffer.alloc(52)),incomingItem(name,kind,size),...blocks,packet(104)]
  return { signal, progress, port:{ write:async () => {}, receive:async () => frames.shift() } }
}

test('Finder waits for a matching mouse-up, resolves the final physical point and saves there',async t => {
  const win = { isDestroyed:()=>false,isFocused:()=>true,webContents:{send:channel=>events.push(channel)} }
  const events = [], requests = [], positions = []
  const state = transferSession({mode:'ard',name:'Mac',host:'test.invalid'},undefined,async () => {})
  const target = await temp(t)
  t.mock.method(require('node:child_process'),'execFile',(exe,args,options,callback) => {
    assert.equal(path.basename(exe),'RemoteDrag.exe')
    positions.push(args)
    callback(null,Buffer.from(target).toString('base64')+'\r\n')
  })
  const open = async (_,upload) => {
    assert.equal(upload,false)
    const isDir = requests.length > 0
    const data = packet(102,field(Buffer.from('ok')))
    const {port} = isDir ? incoming('folder',2,0,incomingItem('empty',2,0,1),
      incomingItem('nested',2,0,1),incomingItem('子项.txt',1,2,2),data) : incoming('abc.txt',1,2,data)
    const raw = Buffer.concat([word(1),field(Buffer.from('public.file-url')),word(0),word(0),
      field(Buffer.from(isDir?'file:///folder/':'file:///abc.txt'))])
    return {...port,takeOffer:() => drag({length:raw.length,data:deflateSync(raw)}),
      write:async (cmd,body) => requests.push([cmd,body.subarray(10,-1).toString()]),close() {}}
  }
  const screen = {dipToScreenPoint:({x,y}) => ({x:x*2,y:y*2})}
  const manager = transfers(win,state,{screen,dialog:{showOpenDialog:async () => assert.fail('no chooser')}},{open,packaged:true})
  for (const item of [null,'abc.txt','folder']) {
    const token = 'drag-'+item
    const count = requests.length
    const ongoing = manager.action({type:'dragOut',token})
    await manager.action({type:'dragEnd',token:'old',point:{x:0,y:0}})
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(requests.length,count)
    assert.equal(positions.length,count)
    assert.equal(events.filter(e=>e==='notice').length,count)
    if (!item) {
      await manager.action({type:'dragEnd',token})
      assert.equal((await ongoing).message,'已取消拖放')
      assert.deepEqual(requests,[])
      continue
    }
    await manager.action({type:'dragEnd',token,point:{x:-100,y:71}})
    await manager.action({type:'dragEnd',token,point:{x:90,y:60}})
    const saved = path.join(target,item)
    assert.equal((await ongoing).message,'已保存到 '+saved)
    assert.deepEqual(positions.at(-1),['-200','142'])
    assert.deepEqual(requests.at(-1),[1,'/'+item])
    assert.equal(requests.length,count+1)
    if (item === 'folder') {
      assert.deepEqual(await fs.readdir(path.join(saved,'empty')),[])
      assert.equal(await fs.readFile(path.join(saved,'nested','子项.txt'),'utf8'),'ok')
    } else assert.equal(await fs.readFile(saved,'utf8'),'ok')
    assert.ok(!manager.busy())
  }
  assert.equal(events.filter(e => e==='file-drag-start').length,3)
})

test('release before the native offer resolves is retained, invalid location never starts a download',async t => {
  const win = {isDestroyed:()=>false,isFocused:()=>true,webContents:{send() {}}}
  const pending = Promise.withResolvers()
  const commands = []
  const state = transferSession({mode:'ard',name:'Mac',host:'test.invalid'},undefined,async () => {})
  t.mock.method(require('node:child_process'),'execFile',(exe,args,options,done) => {
    assert.deepEqual(args,['20','30'])
    done(Object.assign(Error('no view'),{code:11}))
  })
  const manager = transfers(win,state,{screen:{dipToScreenPoint:p=>p}},{open:()=>pending.promise,packaged:true})
  const action = manager.action({type:'dragOut',token:'a'})
  await manager.action({type:'dragEnd',token:'a',point:{x:20,y:30}})
  pending.resolve({takeOffer:()=>drag(offer('a')),write:async cmd=>commands.push(cmd),close() {}})
  await assert.rejects(action,/D11/)
  assert.ok(!commands.includes(1))
  assert.ok(!manager.busy())
})

test('independent compressed data, bad names, links, truncation and collisions',async t => {
  const dir = await temp(t)
  const raw = Buffer.from('example')
  const block = packet(103,Buffer.concat([Buffer.from([0,1]),word(raw.length),field(deflateSync(raw))]))
  await download(incoming('a',1,raw.length,block),'/a',dir)
  await assert.rejects(download(incoming('a',1,0),'/a',dir))
  assert.deepEqual(await fs.readFile(path.join(dir,'a')),raw)
  await assert.rejects(download(incoming('../x',1,0),'/x',dir))
  await assert.rejects(download(incoming('link',3,0),'/link',dir))
  await assert.rejects(download(incoming('truncated',1,20,block),'/truncated',dir))
  await assert.rejects(download(incoming('short',1,1,block),'/short',dir))
})

test('a single download uses its item size if the Mac omits the overall byte count',async t => {
  const target = await temp(t), reports = []
  const job = incoming('test',1,3,packet(102,field(Buffer.from('abc'))))
  await download({...job,progress:data=>reports.push(data)},'/test',target)
  assert.equal(reports[0].batchTotal,null)
  assert.equal(reports[1].batchTotal,3)
  assert.equal(reports.at(-1).bytes,3)
})

test('Mac reuses its zlib dictionary across compressed chunks',async t => {
  const dir = await temp(t), encoder = createDeflate()
  t.after(() => encoder.destroy())
  const compressed = [], packets = []
  encoder.on('data',chunk => compressed.push(chunk))
  const raw = Buffer.from('repeated payload'.repeat(1024))
  for (let i=0; i<3; i++) {
    encoder.write(raw)
    await new Promise(resolve => encoder.flush(constants.Z_SYNC_FLUSH,resolve))
    packets.push(packet(103,Buffer.concat([Buffer.from([0,1]),word(raw.length),field(Buffer.concat(compressed.splice(0)))])))
  }
  const out = await download(incoming('stream',1,raw.length*3,...packets),'/stream',dir)
  assert.deepEqual(await fs.readFile(out),Buffer.concat([raw,raw,raw]))
  const bad = packet(103,Buffer.concat([Buffer.from([0,1]),word(1),field(deflateSync(raw))]))
  await assert.rejects(download(incoming('oversize',1,1,bad),'/oversize',dir))
})

test('a stalled drop cancels the remote helper and wakes the pending reader',async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const commands = []
  let finish
  const port = {
    dropAt:async () => {},write:async c => commands.push(c),close:() => finish(null),
    receive:() => new Promise(resolve => { finish=resolve; t.mock.timers.tick(5000) })
  }
  await assert.rejects(withCopy(async () => port,true,signal,progress,
    job => dropDirectory(job,point,'x')), /访达未确认落点/)
  assert.deepEqual(commands,[5])
})

test('abort while waiting for a drop, unavailable capability and remote errors',async t => {
  const controller = new AbortController()
  const events = []
  const port = { async write(c) { events.push(c) },close() { finish(null) },dropAt:async () => {},
    receive:async () => { controller.abort(); return pending } }
  let finish
  const pending = new Promise(resolve => { finish = resolve })
  const run = job => dropDirectory(job,point,'x')
  assert.equal(await withCopy(async () => null,true,signal,progress,run),null)
  await assert.rejects(withCopy(async () => port,true,controller.signal,progress,run),{name:'AbortError'})
  assert.deepEqual(events,[5])
  const tree = await listTree(await temp(t),signal)
  for (const status of [packet(200,Buffer.from([0,1])),packet(200),null]) {
    port.receive = async () => status
    await assert.rejects(withCopy(async () => port,true,signal,progress,job => upload(job,tree,'/target')))
  }
})

async function finderPaste(t,mode,open) {
  const dir = await temp(t)
  const file = path.join(dir,'文 件 #1.txt'), sub = path.join(dir,'目录')
  await fs.writeFile(file,'hello')
  await fs.mkdir(sub)
  await fs.writeFile(path.join(sub,'child'),'world')
  const {pathToFileURL} = require('node:url')
  if (!['win32','darwin'].includes(process.platform)) {
    const reader = require('../../electron/main/files/clipboard-files.cjs')
    const original = reader.readClipboardFiles
    t.mock.method(reader,'readClipboardFiles',clipboard=>original(clipboard,'darwin'))
  }
  const list = [file,sub].map(f=>pathToFileURL(f).href).join('\r\n')
  const clipboard = {read:async()=>[{types:['text/uri-list'],getType:async()=>new Blob([list])}]}
  const state = transferSession({mode,name:'Mac',host:'test.invalid'},{method:'sftp'},assert.fail)
  const sent = []
  const win = {isFocused:()=>true,isDestroyed:()=>false,webContents:{send:(_,e)=>sent.push(e)}}
  const host = {clipboardVersion:()=>3}
  const service = transfers(win,state,{clipboard,promptFiles:assert.fail,uploadFiles:assert.fail},
    {open,packaged:true},{host,open,mode:()=>'auto'})
  return {service,win,sent,host}
}

for (const mode of ['ard','ard-high-performance']) {
  test(mode+' Windows paste sends one Finder drop, then files and folders with no SFTP',async t=>{
    const commands = [], names = [], data = []
    let received = false
    const done = Promise.withResolvers()
    const f = await finderPaste(t,mode,async (id,upload,clipboard) => {
      assert.ok(id && upload && !clipboard)
      return {
        async dropAt(x,y,length,data) {
          assert.deepEqual({x,y},point)
          assert.deepEqual(draggedItems(drag({length,data})).map(item=>item.path),['/文 件 #1.txt','/目录'])
        },
        async receive() {
          if (!received) { received=true; return folder }
          return done.promise
        },
        async write(command,body) {
          assert.ok(received)
          commands.push(command)
          if (command===2) assert.equal(body.subarray(10,-1).toString(),'/Users/test/桌面')
          if (command===101) names.push([body.readUInt16BE(92),body.subarray(104,-1).toString()])
          if (command===102) data.push(body.subarray(4).toString())
          if (command===104) done.resolve(packet(200))
        },close(){}
      }
    })
    const request = mode === 'ard' ? await f.service.inspectPaste() : {}
    if (mode === 'ard') assert.ok(request.token)
    const result = await f.service.action({type:'paste',point,...request})
    assert.match(result.message,/已粘贴到 Mac · 2 项/)
    assert.deepEqual(commands,[2,100,101,102,101,101,102,104])
    assert.deepEqual(names,[[0,'文 件 #1.txt'],[0,'目录'],[1,'child']])
    assert.deepEqual(data,['hello','world'])
    assert.equal(f.sent.at(-1).batchTotal,10)
    assert.equal(f.service.busy(),false)
  })
}

test('missing Finder click, no permissions, changed focus and rejected destinations never open SFTP',async t=>{
  const sent = []
  let allow = false, loseFocus = true
  const f = await finderPaste(t,'ard',async()=>allow ? {
    async dropAt(){}, async receive(){
      if (loseFocus) { f.win.isFocused=()=>false; return folder }
      return null
    },
    async write(c){sent.push(c)},close(){}
  } : null)
  await assert.rejects(f.service.action({type:'paste'}),/空白处/)
  await assert.rejects(f.service.action({type:'paste',point}),/权限/)
  allow = true
  await assert.rejects(f.service.action({type:'paste',point}),/窗口/)
  f.win.isFocused=()=>true
  loseFocus = false
  await assert.rejects(f.service.action({type:'paste',point}),/传输中断/)
  assert.deepEqual(sent,[5,5])
})
