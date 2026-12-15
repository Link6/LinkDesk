// Run the production JSX with real DOM events and React's delegated listeners.
const { JSDOM } = require('jsdom')
const { registerHooks } = require('node:module')
const { transformSync } = require('esbuild')
const { readFileSync } = require('node:fs')

registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.jsx')) return next(url, context)
    const source = transformSync(readFileSync(new URL(url), 'utf8'), {
      loader: 'jsx', jsx: 'automatic', format: 'cjs'
    }).code
    return { format: 'commonjs', source, shortCircuit: true }
  }
})
const { window } = new JSDOM()
global.window = window
global.document = window.document
module.exports = window
