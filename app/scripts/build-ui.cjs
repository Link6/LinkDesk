const root = require('../electron/root.cjs')
const fs = require('node:fs')
const path = require('node:path')
const { buildSync } = require('esbuild')

// Dev and release use the same production bundles. No dev server or runtime
// dependency on node_modules in the sandboxed renderers.
const options = {
  absWorkingDir: root, bundle: true, format: 'iife', platform: 'browser',
  jsx: 'automatic', minify: true, legalComments: 'inline',
  define: { 'process.env.NODE_ENV': '"production"' }
}

function bundlePages(directory) {
  const outdir = path.join(directory, 'frontend/dist')
  buildSync({ ...options, entryPoints: ['frontend/src/home.jsx', 'frontend/src/file-dialog.jsx'], outdir })
  for (const name of ['react', 'react-dom', 'scheduler']) {
    const file = path.join(path.dirname(require.resolve(name)), 'LICENSE')
    fs.copyFileSync(file, path.join(outdir, name + '.LICENSE'))
  }
}

// Electron's sandbox allows the electron builtin, but no local require().
function bundleViewer(directory) {
  const outfile = path.join(directory, 'frontend/dist/viewer.cjs')
  buildSync({
    ...options,
    entryPoints: ['electron/preload/viewer.js'],
    outfile,
    loader: { '.css': 'text', '.svg': 'dataurl' },
    external: ['electron']
  })
  return outfile
}

if (require.main === module) {
  bundlePages(root)
  bundleViewer(root)
}
module.exports = { bundlePages, bundleViewer }
