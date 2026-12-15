const test = require('node:test')
const assert = require('node:assert/strict')
const { deviceOptions, presets } = require('../../shared/device-options.cjs')
const { selectedOptions } = require('../../frontend/src/features/devices/deviceDraft.ts')

test('the active scene fills defaults below explicit device and temporary options', () => {
  const prefs = Object.freeze({ smartKeys:false, autoStart:false, fullscreen:true })
  const saved = Object.freeze({ scene:'travel', clipboard:'off', audio:false, zoom:'125' })
  const temporary = Object.freeze({ scene:'coding', zoom:'150', clipboard:'unknown', autoStart:true })
  const live = deviceOptions(saved, prefs, temporary)
  assert.deepEqual(live, {
    scene:'coding', quality:'sharp', keyMode:'developer', smartKeys:true, zoom:'150',
    audio:false, clipboard:'off', autoStart:true, fullscreen:true, mini:false, glass:'clear'
  })
  live.clipboard = 'auto'
  assert.equal(deviceOptions(saved, prefs, temporary).clipboard, 'off')
  assert.deepEqual(deviceOptions(saved, prefs), { ...presets(prefs).travel, clipboard:'off', zoom:'125' })
})

test('the editor sends sparse overrides that reproduce the selected scene and controls', () => {
  const prefs = { autoStart:false, smartKeys:false, fullscreen:true }
  const scenes = presets(prefs)
  for (const scene of Object.values(scenes)) {
    const draft = { ...scene, zoom:'125', clipboard:'off', mini:false, fullscreen:true }
    const patch = selectedOptions('ard-high-performance', false, draft, scene)
    assert.equal(Object.hasOwn(patch, 'autoStart'), false)
    assert.deepEqual(deviceOptions(patch, prefs), draft)
  }
})

test('a higher keyboard setting wins and keyMode takes priority within a layer', () => {
  const saved = { scene:'coding', keyMode:'custom', smartKeys:false }
  assert.equal(deviceOptions(saved).keyMode, 'custom')
  const disabled = deviceOptions(saved, {}, { smartKeys:false })
  assert.equal(disabled.keyMode, 'native')
  assert.equal(disabled.smartKeys, false)
  const enabled = deviceOptions({ smartKeys:false }, {}, { keyMode:'developer' })
  assert.equal(enabled.keyMode, 'developer')
  assert.equal(enabled.smartKeys, true)
})

test('window modes are exclusive across layers and retain legacy mini priority on a tie', () => {
  const modes = (options, temporary) => {
    const { mini, fullscreen } = deviceOptions(options, { fullscreen:true }, temporary)
    return { mini, fullscreen }
  }
  const full = { mini:false, fullscreen:true }
  const mini = { mini:true, fullscreen:false }
  assert.deepEqual(modes({ scene:'watch', fullscreen:true }), full)
  assert.deepEqual(modes({ scene:'video', mini:true }), mini)
  assert.deepEqual(modes({ mini:true }, { fullscreen:true }), full)
  assert.deepEqual(modes({ fullscreen:true }, { mini:true }), mini)
  assert.deepEqual(modes({ mini:true, fullscreen:true }), mini)
})
