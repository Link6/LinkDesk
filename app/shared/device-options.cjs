// @ts-check
/** @import { Preferences, Settings } from '../../contracts/settings.ts' */

/** @type {Preferences} */
const defaults = { smartKeys: true, autoStart: true, fullscreen: false, autoUpdate: true, autoPing: true }
const preferenceKeys = /** @type {(keyof Preferences)[]} */ (Object.keys(defaults))

/** @param {Partial<Preferences>} [values] @param {Partial<Preferences>} [base] */
function preferences(values, base = defaults) {
  const result = { ...defaults }
  for (const key of preferenceKeys) {
    const value = values?.[key]
    const previous = base?.[key]
    if (typeof value === 'boolean') result[key] = value
    else if (typeof previous === 'boolean') result[key] = previous
  }
  return result
}

// Keep the user's explicit overrides separate from defaults. A device using
// the default scene should still pick up later global preference changes.
/** @satisfies {Record<Settings['scene'], Partial<Settings>>} */
const scenes = {
  default: {},
  office: { keyMode: 'office', quality: 'sharp', clipboard: 'auto' },
  coding: { keyMode: 'developer', quality: 'sharp', clipboard: 'manual' },
  video: { quality: 'smooth', audio: true, fullscreen: true },
  travel: { quality: 'save', audio: false, clipboard: 'manual' },
  watch: { quality: 'save', audio: false, clipboard: 'off', mini: true, fullscreen: false }
}
const sceneNames = /** @type {Settings['scene'][]} */ (Object.keys(scenes))
/** @satisfies {{ [K in keyof Settings as Settings[K] extends string ? K : never]: Settings[K][] }} */
const choices = {
  scene: sceneNames,
  keyMode: ['office', 'native', 'developer', 'custom'],
  glass: ['clear', 'frosted', 'contrast'],
  zoom: ['fit', '100', '125', '150', '200'],
  quality: ['auto', 'sharp', 'smooth', 'save'],
  clipboard: ['auto', 'manual', 'off']
}

/** @param {Record<string, unknown>} [input] @returns {Partial<Settings>} */
function overrides(input) {
  /** @type {Record<string, string | boolean>} */
  const selected = {}
  for (const [key, allowed] of Object.entries(choices)) {
    const value = input?.[key]
    if (typeof value === 'string' && allowed.some(choice => choice === value)) selected[key] = value
  }
  for (const key of ['smartKeys', 'autoStart', 'fullscreen', 'audio', 'mini']) {
    const value = input?.[key]
    if (typeof value === 'boolean') selected[key] = value
  }
  return selected
}

/** @param {Partial<Settings>} [options] @param {Partial<Preferences>} [prefs] */
function deviceOptions(options, prefs) {
  const global = preferences(prefs)
  const selected = overrides(options)
  const scene = selected.scene || 'default'
  /** @type {Settings} */
  const result = {
    scene, autoStart: global.autoStart, fullscreen: global.fullscreen, smartKeys: global.smartKeys,
    keyMode: global.smartKeys ? 'office' : 'native', zoom: 'fit', audio: true,
    glass: 'clear', quality: 'auto', mini: false, clipboard: 'auto', ...scenes[scene], ...selected
  }
  if (!selected.keyMode && selected.smartKeys !== undefined) {
    result.keyMode = selected.smartKeys ? 'office' : 'native'
  }
  result.smartKeys = result.keyMode !== 'native'
  if (result.mini) result.fullscreen = false
  return result
}

/** @param {Partial<Preferences>} [prefs] */
function presets(prefs) {
  const entries = sceneNames.map(scene => [scene, deviceOptions({ scene }, prefs)])
  return /** @type {Record<Settings['scene'], Settings>} */ (Object.fromEntries(entries))
}

module.exports = { deviceOptions, overrides, preferences, presets }
