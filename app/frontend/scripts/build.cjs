const fs = require('node:fs')
const path = require('node:path')
const { buildSync } = require('esbuild')

const root = path.resolve(__dirname, '..')
const browser = {
  bundle: true, format: 'iife', platform: 'browser', jsx: 'automatic',
  minify: true, legalComments: 'inline', define: { 'process.env.NODE_ENV': '"production"' }
}

function buildPages(outdir = path.join(root, 'dist')) {
  buildSync({ ...browser, absWorkingDir: root, entryPoints: ['src/home.jsx', 'src/file-dialog.jsx'], outdir })
  for (const name of ['react', 'react-dom', 'scheduler']) {
    const file = path.join(path.dirname(require.resolve(name)), 'LICENSE')
    fs.copyFileSync(file, path.join(outdir, name + '.LICENSE'))
  }
}

if (require.main === module) buildPages()
module.exports = { buildPages, browser }
