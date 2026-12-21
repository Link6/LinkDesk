const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { operationError } = require('../../shared/failure.cjs')
const { failure } = require('../../electron/main/ipc/requests.ts')
const { createDeviceOperations } = require('../../electron/main/application/device-operations.ts')
const { createConnectionService } = require('../../electron/main/application/connection-service.ts')
const { createDeviceService } = require('../../electron/main/application/device-service.ts')
const { createWindowManager } = require('../../electron/main/windows/window-manager.cjs')
const { resolveDevice, saveProfile } = require('../../electron/main/storage/profiles.cjs')
const { openVault } = require('../../electron/main/storage/vault.cjs')
const { target } = require('../../electron/main/connection/endpoint.ts')
const { magicPacket, route } = require('../../electron/main/connection/network.cjs')

const device = { id:'one', mode:'ard', username:'tester', host:'example.invalid', port:5900 }
const invalid = { code:'INVALID_REQUEST' }

test('known application codes survive IPC classification without trusting foreign codes', () => {
  for (const code of ['INVALID_REQUEST','INVALID_RESPONSE','CONNECTION_FAILED','CONNECTION_TIMEOUT',
    'AUTH_FAILED','SESSION_CLOSED','ENGINE_EXITED','TRANSFER_FAILED','STORAGE_ERROR','UPDATE_FAILED',
    'CANCELLED','WINDOW_EXITED','OPERATION_FAILED']) {
    const channel = code === 'STORAGE_ERROR' ? 'connect' : 'save-device'
    assert.deepEqual(failure(channel, operationError(code, '固定提示')), { code, error:'固定提示' })
  }
  assert.equal(failure('connect', { code:'constructor' }).code, 'CONNECTION_FAILED')
  assert.equal(failure('connect', { code:'ETIMEDOUT' }).code, 'CONNECTION_TIMEOUT')
  const disk = Object.assign(Error('private path'), { code:'ENOSPC', syscall:'write' })
  assert.deepEqual(failure('connect', disk), { code:'STORAGE_ERROR', error:'无法访问本地数据，请检查权限和可用空间。' })
})

test('both duplicate checks report invalid input instead of a disk failure', () => {
  const recent = [device, { ...device, id:'two', host:'other.invalid' }]
  for (const operation of [
    () => resolveDevice(recent, { ...device, id:undefined }, true),
    () => saveProfile(recent, { ...device, id:'two' })
  ]) {
    assert.throws(operation, err => {
      const result = failure('save-device', err)
      assert.equal(result.code, 'INVALID_REQUEST')
      assert.match(result.error, /地址和端口/)
      return true
    })
  }
})

test('invalid profile, route and login parameters are rejected at their source', async () => {
  for (const patch of [{ host:'bad host' }, { port:0 }, { username:'' }, { wakeMac:'invalid' }]) {
    assert.throws(() => resolveDevice([], { ...device, ...patch }), invalid)
  }
  assert.throws(() => target({ ...device, password:'' }), invalid)
  assert.throws(() => magicPacket('invalid'), invalid)
  await assert.rejects(route({ ...device, useBackup:true }, device), invalid)
  await assert.rejects(createDeviceService({}).saveOffline({ ...device, autoBackup:true }, device), invalid)
  await assert.rejects(createConnectionService({}).prepare(
    { ...device, useSavedPassword:true, savePassword:true }, device, new AbortController().signal
  ), invalid)
})

test('abort signals, Node cancellations and app shutdown retain cancellation status', async () => {
  const operations = createDeviceOperations()
  await operations.close()
  await assert.rejects(operations.run(assert.fail), { code:'CANCELLED', message:'应用正在关闭。' })
  for (const cause of [operations.signal.reason, AbortSignal.abort().reason,
    Object.assign(Error('cancel'), { code:'ABORT_ERR' }), { name:'AbortError' }]) {
    assert.equal(failure('save-device', cause).code, 'CANCELLED')
    assert.equal(failure('connect', cause).code, 'CANCELLED')
  }
})

test('invalid password format and an unavailable vault remain distinguishable during connect', async () => {
  const vault = await openVault(path.join(os.tmpdir(), randomUUID()), {
    isAsyncEncryptionAvailable:async () => true,
    decryptStringAsync:async () => assert.fail('unexpected read'),
    encryptStringAsync:async () => { throw Error('private provider detail') }
  }, 'darwin')
  await assert.rejects(vault.seal(device, '', vault.begin(device)), invalid)
  await assert.rejects(vault.seal(device, 'fixture', vault.begin(device)), err => {
    const result = failure('connect', err)
    assert.equal(result.code, 'STORAGE_ERROR')
    assert.doesNotMatch(result.error, /private|fixture/)
    return true
  })
})

test('closing the app during window loading overrides the subsequent navigation failure', async () => {
  const windows = createWindowManager({ isQuitting:() => false }, {})
  const control = new AbortController()
  const load = Promise.withResolvers()
  const win = {
    loadURL:() => load.promise, isDestroyed:() => false,
    webContents:{ stop:() => load.reject(Error('navigation stopped')) }
  }
  const pending = windows.show({ win, c:{ engine:{} } }, control.signal)
  control.abort()
  await assert.rejects(pending, err => failure('connect', err).code === 'CANCELLED')
  const quitting = createWindowManager({ isQuitting:() => true }, {})
  await assert.rejects(quitting.fileAction({}, {}), { code:'CANCELLED' })
})
