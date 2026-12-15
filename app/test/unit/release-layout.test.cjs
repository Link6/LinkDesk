const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { applicationFiles } = require('../../scripts/release-files.cjs')
const root = path.resolve(__dirname,'../..')

for (const platform of ['win32','darwin']) {
  test(platform + ' release includes all local main process dependencies', () => {
    const files = new Set(applicationFiles(platform))
    for (const file of files) {
      assert.ok(fs.statSync(path.join(root,file)).isFile(), file)
      if (!file.endsWith('.cjs')) continue
      const code = fs.readFileSync(path.join(root,file),'utf8')
      for (const [, dependency] of code.matchAll(/require\(['"](\.[^'"]+)['"]\)/g)) {
        const name = path.posix.join(path.posix.dirname(file), dependency)
        if (name === 'scripts/build-ui.cjs') continue // development only
        if (name === 'electron/main/windows/windows-modifiers.cjs' && platform !== 'win32') continue
        assert.ok(files.has(name), file + ' needs ' + name)
      }
    }
  })
}
