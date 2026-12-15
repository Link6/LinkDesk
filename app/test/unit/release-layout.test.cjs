const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { applicationFiles } = require('../../scripts/release-files.cjs')
const root = path.resolve(__dirname,'../..')

// Node erases type-only imports when loading the main process. Every runtime
// import, including lazy require() calls inside handlers, must ship with it.
function runtimeImports(file, code) {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest)
  const paths = new Set()
  function visit(node) {
    let specifier
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) specifier = node.moduleSpecifier
    if (ts.isExportDeclaration(node) && !node.isTypeOnly) specifier = node.moduleSpecifier
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) specifier = node.arguments[0]
    if (specifier && ts.isStringLiteral(specifier) && specifier.text.startsWith('.')) paths.add(specifier.text)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return [...paths]
}

test('packaging distinguishes runtime dependencies from erased contracts', () => {
  const paths = runtimeImports('fixture.ts', `
    import type { Session } from './session.ts'
    export type { Device } from './device.ts'
    import { openStore } from './storage.cjs'
    export { routes } from './routes.ts'
    function start() { return require('./engine.cjs') }
    async function load() { return import('./lazy.ts') }
  `)
  assert.deepEqual(paths, ['./storage.cjs', './routes.ts', './engine.cjs', './lazy.ts'])
})

for (const platform of ['win32','darwin']) {
  test(platform + ' release includes all local main process dependencies', () => {
    const files = new Set(applicationFiles(platform))
    for (const file of files) {
      assert.ok(fs.statSync(path.join(root,file)).isFile(), file)
      if (!/\.(?:cjs|js|ts)$/.test(file)) continue
      const code = fs.readFileSync(path.join(root,file),'utf8')
      for (const dependency of runtimeImports(file, code)) {
        const name = path.posix.join(path.posix.dirname(file), dependency)
        if (name === 'scripts/build-ui.cjs') continue // development only
        if (name === 'electron/main/windows/windows-modifiers.cjs' && platform !== 'win32') continue
        assert.ok(files.has(name), file + ' needs ' + name)
      }
    }
  })
}
