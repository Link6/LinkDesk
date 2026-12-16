const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { resolveDrop, receiveDrop, buildRemoteDrag } = require('../../electron/main/files/windows-drag.ts')

async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'LinkDesk-test-'))
  t.after(() => fs.rm(dir,{recursive:true,force:true}))
  return dir
}

test('resolve point rejects malformed paths and ambiguous Explorer tabs',async t => {
  const signal = new AbortController().signal
  let error = null
  t.mock.method(require('node:child_process'),'execFile',(exe,args,options,done) => done(error,Buffer.from('relative').toString('base64')))
  await assert.rejects(resolveDrop(true,signal,{x:1,y:1}),/D17/)
  error = Object.assign(Error('tab'),{code:13})
  await assert.rejects(resolveDrop(true,signal,{x:1,y:1}),/D13/)
})

test('desktop resolver keeps the redirected directory, distinguishes desktop failures and never guesses a destination',async t => {
  const dir = await temp(t)
  const desktop = path.join(dir,'OneDrive - Test','桌面')
  await fs.mkdir(desktop,{recursive:true})
  const point = {x:-720,y:440}
  const signal = new AbortController().signal
  let code = 0
  t.mock.method(require('node:child_process'),'execFile',(exe,args,options,done) => {
    assert.deepEqual(args,['-720','440'])
    done(code ? Object.assign(Error('desktop'),{code}) : null,Buffer.from(desktop).toString('base64')+'\r\n')
  })
  const target = await resolveDrop(true,signal,point)
  const saved = await receiveDrop(target,signal,async dir => {
    const file = path.join(dir,'示例.txt')
    await fs.writeFile(file,'desktop')
    return file
  })
  assert.equal(saved,path.join(desktop,'示例.txt'))
  assert.equal(await fs.readFile(saved,'utf8'),'desktop')
  for (code of [20,21,22]) {
    await assert.rejects(resolveDrop(true,signal,point),new RegExp('D'+code))
  }
})

test('duplicate files and folders are numbered without modifying originals',async t => {
  const target = await temp(t)
  const signal = new AbortController().signal
  await fs.writeFile(path.join(target,'abc.txt'),'old')
  await fs.mkdir(path.join(target,'a.b'))
  for(const item of ['abc.txt','a.b']) {
    let stage
    const result = await receiveDrop(target,signal,async folder => {
      stage = folder
      const entry = path.join(folder,item)
      if (item==='abc.txt') await fs.writeFile(entry,'ok')
      else await fs.mkdir(path.join(entry,'child'),{recursive:true})
      return entry
    })
    assert.equal(path.basename(result),item==='abc.txt'?'abc (1).txt':'a.b (1)')
    await assert.rejects(fs.stat(stage),{code:'ENOENT'})
  }
  assert.equal(await fs.readFile(path.join(target,'abc.txt'),'utf8'),'old')
  assert.equal(await fs.readFile(path.join(target,'abc (1).txt'),'utf8'),'ok')
  assert.deepEqual(await fs.readdir(path.join(target,'a.b')),[])
  assert.deepEqual(await fs.readdir(path.join(target,'a.b (1)')),['child'])
})

test('no transfer to invalid targets, failure and abort remove partial staging data',async t => {
  const target = await temp(t), control = new AbortController()
  await assert.rejects(receiveDrop(path.join(target,'missing'),control.signal,async()=>assert.fail()),{code:'ENOENT'})
  for (const abort of [false,true]) {
    let stage
    await assert.rejects(receiveDrop(target,control.signal,async folder => {
      stage = folder
      const file = path.join(folder,'a')
      await fs.writeFile(file,'partial')
      if (!abort) throw Error('incomplete')
      control.abort()
      return file
    }),abort ? {name:'AbortError'} : /incomplete/)
    await assert.rejects(fs.stat(stage),{code:'ENOENT'})
    assert.deepEqual(await fs.readdir(target),[])
  }
})

test('build the Windows Explorer drop resolver', {skip:process.platform !== 'win32'}, async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(),'LinkDesk-drag-build-'))
  t.after(() => fs.rm(folder,{recursive:true,force:true}))
  assert.ok((await fs.stat(buildRemoteDrag(folder))).isFile())
})
