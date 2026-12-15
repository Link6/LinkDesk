const test = require('node:test')
const assert = require('node:assert/strict')
const { build } = require('esbuild')
const { options } = require('../../frontend/scripts/preview.cjs')
const { browser } = require('../../frontend/scripts/build.cjs')

test('the preview provides all three views without a dependency on desktop or engine code', async () => {
  const { metafile } = await build({ ...options, metafile: true })
  const outputs = new Set(Object.keys(metafile.outputs))
  for (const file of ['index.html', 'file-dialog.html', 'viewer.html', 'dist/home.js',
    'dist/file-dialog.js', 'dist/viewer.js', 'styles/home.css', 'styles/file-dialog.css', 'assets/brand.svg']) {
    assert.ok(outputs.has(options.outdir + '/' + file), file)
  }
  for (const name of Object.keys(metafile.inputs)) {
    assert.doesNotMatch(name, /(?:^|\/)(?:electron|zdesk)\//, name)
  }
})

test('the desktop pages and viewer controls do not pull in preview fixtures', async () => {
  const { metafile } = await build({
    ...browser, absWorkingDir: options.absWorkingDir, write: false, metafile: true,
    entryPoints: ['src/home.jsx', 'src/file-dialog.jsx', 'src/viewer/mountViewer.js'],
    outdir: 'dist', loader: { '.css': 'text', '.svg': 'dataurl' }
  })
  for (const name of Object.keys(metafile.inputs)) {
    assert.doesNotMatch(name, /^(?:preview\/|\.\.\/electron\/)/, name)
  }
})
