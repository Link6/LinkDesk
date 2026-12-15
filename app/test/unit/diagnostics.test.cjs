const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createDiagnostics } = require('../../electron/main/diagnostics.ts')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'linkdesk-diag-'))
  t.after(() => fs.rm(root, {recursive:true, force:true}))
  return root
}

test('only known sources and codes reach disk, without payloads or exception text', async t => {
  const root = await fixture(t)
  const log = createDiagnostics(root)
  const sample = 'mock device and clipboard contents'
  log.report('connect', 'CONNECTION_FAILED', { detail:sample })
  log.report('connect', sample)
  log.report(sample, 'CONNECTION_FAILED')
  log.report('connect', new Error(sample))
  log.report('connect', '__proto__')
  await log.flush()
  const text = await fs.readFile(path.join(root, 'events.jsonl'), 'utf8')
  assert.ok(!text.includes(sample))
  const row = JSON.parse(text)
  assert.deepEqual(row, { at:new Date(row.at).toISOString(), source:'connect', code:'CONNECTION_FAILED' })
})

test('concurrent reports rotate in order and retain only two files', async t => {
  const root = await fixture(t)
  const log = createDiagnostics(root, 110)
  for (const code of ['SESSION_CLOSED', 'ENGINE_EXITED', 'STORAGE_ERROR']) log.report('session', code)
  await log.flush()
  const files = (await fs.readdir(root)).sort()
  assert.deepEqual(files, ['events.jsonl', 'events.jsonl.1'])
  const read = async name => JSON.parse(await fs.readFile(path.join(root, name), 'utf8')).code
  assert.deepEqual(await Promise.all(files.map(read)), ['STORAGE_ERROR', 'ENGINE_EXITED'])
})

test('a burst is bounded and a drained queue accepts new events', async t => {
  const root = await fixture(t)
  const log = createDiagnostics(root)
  for (let n = 0; n < 256; n++) log.report('connect', 'CONNECTION_FAILED')
  await log.flush()
  log.report('shutdown', 'OPERATION_FAILED')
  await log.flush()
  const events = (await fs.readFile(path.join(root, 'events.jsonl'), 'utf8'))
    .trim().split('\n').map(line => JSON.parse(line))
  assert.equal(events.length, 129)
  assert.ok(events.slice(0, -1).every(event => event.source === 'connect'))
  assert.equal(events.at(-1).source, 'shutdown')
})

test('a failing destination does not block shutdown or poison later writes', async t => {
  const root = await fixture(t)
  const directory = path.join(root, 'logs')
  await fs.writeFile(directory, 'test')
  const log = createDiagnostics(directory)
  log.report('startup', 'OPERATION_FAILED')
  await log.flush()
  await fs.unlink(directory)
  log.report('shutdown', 'STORAGE_ERROR')
  await log.flush()
  assert.deepEqual(await fs.readdir(directory), ['events.jsonl'])
})
