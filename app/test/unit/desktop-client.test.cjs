const test = require('node:test')
const assert = require('node:assert/strict')
const { createDesktopClient, errorMessage } = require('../../frontend/src/services/client.ts')

test('home actions preserve known failure codes and the original user-facing message', async () => {
  for (const code of ['CONNECTION_TIMEOUT', 'AUTH_FAILED', 'CANCELLED', 'INVALID_REQUEST', 'INVALID_RESPONSE']) {
    const client = createDesktopClient({ connect:async () => ({ error:'设备未响应', code }) })
    await assert.rejects(client.invoke('connect', {}), error =>
      error instanceof Error && error.code === code && errorMessage(error) === '设备未响应')
  }
})

test('unclassified preview failures retain the message without propagating arbitrary codes', async () => {
  for (const code of [undefined, 'unknown', '__proto__']) {
    const client = createDesktopClient({ refresh:async () => ({ error:'刷新失败', code }) })
    await assert.rejects(client.invoke('refresh'), { message:'刷新失败', code:'OPERATION_FAILED' })
  }
})
