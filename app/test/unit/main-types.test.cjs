const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

test('every main process source is covered by strict TypeScript checking', () => {
  const root = path.resolve(__dirname, '../..')
  const config = ts.getParsedCommandLineOfConfigFile(path.join(root, 'tsconfig.json'), {}, ts.sys)
  assert.equal(config.errors.length, 0)
  assert.equal(config.options.strict, true)
  for (const option of ['noImplicitAny', 'strictNullChecks', 'strictFunctionTypes']) {
    assert.notEqual(config.options[option], false, option)
  }
  // allowJs by itself only infers declarations. Inspect the directive parsed
  // by TypeScript so new CommonJS files cannot silently skip diagnostics.
  const main = path.join(root, 'electron/main')
  const included = new Set(config.fileNames.map(name => path.resolve(name)))
  for (const name of fs.readdirSync(main, { recursive:true })) {
    if (!/\.[cm]?[jt]sx?$/.test(name)) continue
    const file = path.join(main, name)
    assert.ok(included.has(file), name + ' is missing from tsconfig.json')
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest)
    const enabled = source.checkJsDirective?.enabled
    assert.notEqual(enabled, false, name + ' disables checking')
    if (/\.[cm]?jsx?$/.test(name)) assert.ok(enabled ?? config.options.checkJs, name + ' needs @ts-check')
  }
})
