const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { setImmediate: tick } = require('node:timers/promises')
const { build } = require('esbuild')
const { JSDOM } = require('jsdom')
const { options } = require('../../frontend/scripts/preview.cjs')
const { browser } = require('../../frontend/scripts/build.cjs')
const { mockDesktop } = require('../../frontend/preview/desktop.ts')

let preview
function buildPreview() {
  return preview ??= build({ ...options, metafile: true })
}

test('the preview provides all three views without a dependency on desktop or engine code', async () => {
  const { metafile } = await buildPreview()
  const outputs = new Set(Object.keys(metafile.outputs))
  for (const file of ['index.html', 'file-dialog.html', 'viewer.html', 'dist/home.js',
    'dist/file-dialog.js', 'dist/viewer.js', 'styles/home.css', 'styles/file-dialog.css', 'assets/brand.svg']) {
    assert.ok(outputs.has(options.outdir + '/' + file), file)
  }
  for (const name of Object.keys(metafile.inputs)) {
    assert.doesNotMatch(name, /(?:^|\/)(?:electron|zdesk)\//, name)
  }
})

test('the preview publishes updated defaults and preserves scene-specific overrides', async () => {
  const visits = []
  const api = mockDesktop({ search: '?platform=darwin', assign: url => visits.push(url) })
  const updates = []
  api.onDevices(value => updates.push(value))
  await api.settings({ autoStart: false, fullscreen: true, smartKeys: false })
  const state = await api.snapshot()
  assert.deepEqual(updates, [state])
  assert.equal(state.scenes.default.autoStart, false)
  assert.equal(state.scenes.default.fullscreen, true)
  assert.equal(state.scenes.default.smartKeys, false)
  assert.equal(state.scenes.default.keyMode, 'native')
  assert.equal(state.scenes.office.keyMode, 'office')
  assert.equal(state.scenes.watch.fullscreen, false)
  assert.equal(state.scenes.watch.autoStart, false)
  await api.focusViewer(state.active.id)
  assert.deepEqual(visits, ['viewer.html?platform=darwin'])
})

test('the viewer preview keeps the selected platform and remains interactive after browser Back', async t => {
  const { outputFiles } = await buildPreview()
  const output = name => outputFiles.find(file => file.path === path.resolve(options.absWorkingDir, options.outdir, name)).text
  const { window } = new JSDOM(output('viewer.html'), {
    url: 'http://127.0.0.1/viewer.html?platform=darwin', runScripts: 'outside-only'
  })
  t.after(() => window.close())
  window.structuredClone = structuredClone
  window.eval(output('dist/viewer.js'))
  await tick()
  const host = window.document.getElementById('desktop-tools')
  assert.equal(host.dataset.platform, 'darwin')
  assert.deepEqual([...window.document.links].map(link => link.pathname + link.search),
    ['/?platform=darwin', '/file-dialog.html?platform=darwin'])
  const transition = (type, persisted) => window.dispatchEvent(new window.PageTransitionEvent(type, { persisted }))
  transition('pagehide', true)
  transition('pageshow', true)
  host.shadowRoot.getElementById('tools').click()
  assert.equal(host.shadowRoot.getElementById('sheet').hidden, false)
  transition('pagehide', false)
  assert.equal(host.shadowRoot.childElementCount, 0)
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
