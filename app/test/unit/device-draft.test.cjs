const test = require('node:test')
const assert = require('node:assert/strict')
const { deviceDraft } = require('../../frontend/src/features/devices/deviceDraft.ts')
const { matches, NetworkError } = require('../../frontend/src/features/devices/deviceValidation.ts')
const { presets } = require('../../electron/main/storage/profiles.cjs')
const defaults = presets().default
const fields = {
  host:'[::1]', port:'5900', mode:'vnc', username:'ignored', alias:' ',
  backup:'other.example', wakeMac:'', useBackup:false, autoBackup:true
}
const draft = (changes, options = {}, mac = false) =>
  deviceDraft({ ...fields, ...changes }, mac, { ...defaults, ...options }, defaults)

test('draft preserves endpoint rules, omits implicit defaults, hidden options and transient values', () => {
  const value = draft({ password:'ignored' }, { audio:false, keyMode:'developer', zoom:'125' })
  assert.deepEqual(value, {
    name:'::1', host:'::1', port:5900, mode:'vnc', username:'',
    backupHost:'other.example', backupPort:5900, wakeMac:'', autoBackup:true, options:{ zoom:'125' }
  })
  assert.ok(matches(value, fields))
  assert.ok(!matches(value, { ...fields, port:5901 }))
  const overrides = { audio:false, keyMode:'developer' }
  assert.deepEqual(draft({mode:'ard-high-performance'}, overrides).options, overrides)
  assert.deepEqual(draft({mode:'ard-high-performance'}, overrides, true).options, { audio:false })
})

test('form validation targets the offending network field and validates account and port', () => {
  for (const [field, value] of [['backup',''], ['wakeMac','bad']]) {
    assert.throws(() => draft({[field]:value}), e => e instanceof NetworkError && e.field === field)
  }
  assert.throws(() => draft({mode:'rdp', username:' '}), /账户名/)
  assert.throws(() => draft({port:65536}), /端口/)
  assert.throws(() => draft({host:'test.example:6000'}), /端口/)
})
