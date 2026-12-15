const path = require('node:path')
const { buildSync } = require('esbuild')
const root = require('../electron/root.cjs')
const { buildPages, browser } = require('../frontend/scripts/build.cjs')

function bundlePages(directory) {
  buildPages(path.join(directory, 'frontend/dist'))
}

// Electron's sandbox allows the electron builtin, but no local require().
function bundleViewer(directory) {
  const outfile = path.join(directory, 'frontend/dist/viewer.cjs')
  buildSync({
    ...browser,
    absWorkingDir: root,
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
