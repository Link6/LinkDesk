const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { fixture } = require('../fixtures/sftp-fixture.cjs')
const { uploadFiles } = require('../../electron/main/files/sftp.cjs')
const { transferSession, transfers } = require('../../electron/main/files/transfer.ts')
const { failure } = require('../../electron/main/ipc/requests.ts')

test('SFTP confirms host before login, preserves existing names, sends exact bytes and reports progress', async t => {
  const {input, auth, fingerprint, remote, bytes, folder} = await fixture(t)
  const empty = path.join(folder, '空白.txt')
  await fs.writeFile(empty, '')
  const reports = []
  const answer = Promise.withResolvers(), shown = Promise.withResolvers()
  remote.set('Downloads/试传.bin', Buffer.from('original'))
  const task = uploadFiles({
    ...input, files:[...input.files, empty],
    confirmHost: hash => { shown.resolve(hash); return answer.promise },
    onProgress: update => reports.push(update)
  })
  assert.equal(await shown.promise, fingerprint)
  assert.deepEqual(auth, [])
  answer.resolve(true)
  assert.deepEqual(await task, { names:['试传 (1).bin', '空白.txt'] })
  assert.deepEqual(auth, ['password'])
  assert.equal(remote.get('Downloads/试传.bin').toString(), 'original')
  assert.deepEqual(remote.get('Downloads/试传 (1).bin'), bytes)
  assert.equal(remote.get('Downloads/空白.txt').length, 0)
  assert.deepEqual(reports.filter(r => r.bytes === r.total), [
    { index:0, count:2, name:'试传 (1).bin', bytes:bytes.length, total:bytes.length },
    { index:1, count:2, name:'空白.txt', bytes:0, total:0 }
  ])
})

test('SFTP rejects declined or failed host checks without sending credentials', async t => {
  const {input, auth, remote} = await fixture(t)
  await assert.rejects(uploadFiles({...input, confirmHost:async () => false}), /未确认设备指纹/)
  await assert.rejects(uploadFiles({...input, confirmHost:async () => { throw Error('private') }}), /无法确认设备指纹/)
  assert.deepEqual(auth, [])
  assert.equal(remote.size, 0)
})

test('cancelling a pending host confirmation ignores a late approval', async t => {
  const {input, auth} = await fixture(t)
  const abort = new AbortController()
  const shown = Promise.withResolvers(), answer = Promise.withResolvers()
  const task = uploadFiles({...input, signal:abort.signal,
    confirmHost: () => { shown.resolve(); return answer.promise }})
  await shown.promise
  abort.abort()
  await assert.rejects(task, {name:'AbortError'})
  answer.resolve(true)
  assert.deepEqual(auth, [])
})

test('SFTP rejects invalid local inputs before opening a connection', async t => {
  const {input, folder, auth} = await fixture(t)
  await assert.rejects(uploadFiles({...input, files:[...input.files, folder]}), /普通文件/)
  await assert.rejects(uploadFiles({...input, directory:'../Desktop'}), /目标目录/)
  await assert.rejects(uploadFiles({...input, port:0}), /端口/)
  assert.deepEqual(auth, [])
})

test('SFTP reports a failed login without retrying or disclosing the password', async t => {
  const {input, auth, remote} = await fixture(t)
  await assert.rejects(uploadFiles({...input, password:'incorrect-test-value'}), {
    code:'AUTH_FAILED', message:'SFTP 登录失败，请检查账户、密码和远程登录权限。'
  })
  assert.deepEqual(auth, ['password'])
  assert.equal(remote.size, 0)
})

test('a rejected SFTP login keeps its safe message and code through transfer and IPC', async t => {
  const {input, fingerprint, auth} = await fixture(t)
  const target = { method:'sftp', port:input.port, username:input.username, directory:'Downloads' }
  const state = transferSession({ name:'Fixture', host:input.host, mode:'vnc', username:'' },
    { ...target, fingerprint }, async () => assert.fail('must not save a failed destination'))
  t.after(() => state.close())
  const flow = transfers({ isDestroyed:() => false, webContents:{ send() {} } }, state, {
    safeStorage:{ isAsyncEncryptionAvailable:async () => false },
    promptFiles:async () => ({ ...target, password:'incorrect-test-value', remember:false })
  })
  await assert.rejects(flow.action({type:'drop', files:input.files}), err => {
    assert.deepEqual(failure('viewer-files', err), {
      code:'AUTH_FAILED', error:'SFTP 登录失败，请检查账户、密码和远程登录权限。'
    })
    return true
  })
  assert.deepEqual(auth, ['password'])
  assert.equal(flow.summary().cached, false)
})

test('cancelling the second upload preserves completed files and removes only the partial copy', async t => {
  const {input, remote, bytes, file, removals} = await fixture(t)
  const abort = new AbortController()
  await assert.rejects(uploadFiles({
    ...input, files:[file, file], directory:'Desktop', signal:abort.signal,
    onProgress: update => { if (update.index === 1 && update.bytes > 0) abort.abort() }
  }), {name:'AbortError'})
  assert.deepEqual(removals, ['Desktop/试传 (1).bin'])
  assert.deepEqual(remote.get('Desktop/试传.bin'), bytes)
  assert.equal(remote.size, 1)
})

test('a rejected write cleans up the new file and hides server-provided error details', async t => {
  const {input, remote, removals} = await fixture(t, true)
  await assert.rejects(uploadFiles({...input, directory:'.'}), /^Error: 无法写入远端，请检查目标目录、写入权限和可用空间。$/)
  assert.deepEqual(removals, ['试传.bin'])
  assert.equal(remote.size, 0)
})
