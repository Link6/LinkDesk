const test = require('node:test')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')
const { JSDOM } = require('jsdom')
const { join } = require('node:path')

const { text } = buildSync({
  entryPoints: [join(__dirname, '../../electron/preload/viewer/layout.js')],
  bundle: true, write: false, globalName: 'viewerLayout'
}).outputFiles[0]

test('fit uses CSS dimensions before zoom, including a stylesheet and a replaced canvas', t => {
  const dom = new JSDOM(`
    <style>canvas { width:2048px; height:1536px }</style>
    <div data-linkdesk="screen"><div data-linkdesk="surface">
      <canvas data-linkdesk="picture" width="4096" height="3072"></canvas>
    </div></div>
  `, { runScripts: 'outside-only', pretendToBeVisual: true })
  const { window } = dom
  t.after(() => window.close())
  const observed = new Set()
  window.ResizeObserver = class {
    observe(node) { observed.add(node) }
    unobserve(node) { observed.delete(node) }
    disconnect() { observed.clear() }
  }
  const { createLayout, slot } = window.eval(text + '\nviewerLayout')
  const { document } = window
  const state = { live: true, state: {}, zoom: 'fit', fit: true, top: 0, bottom: 0, barVisible: true }
  const layout = createLayout({
    host: document.body, observeSize() {}, isMac: false, config: {},
    ready: () => false, current: () => state
  })
  layout.trackPicture()
  layout.layout()
  const scale = () => Number(slot('surface').style.zoom)
  const expected = Math.min((window.innerWidth - 1) / 2048, (window.innerHeight - 1) / 1536)
  assert.ok(Math.abs(scale() - expected) < 0.00001)
  const old = slot('picture')
  const next = old.cloneNode()
  next.style.cssText = 'width:512px;height:384px'
  old.replaceWith(next)
  layout.trackPicture()
  layout.layout()
  assert.ok(observed.has(next) && !observed.has(old))
  assert.equal(scale(), 1)
  state.fit = false
  state.zoom = '125'
  window.dispatchEvent(new window.Event('resize'))
  assert.equal(scale(), 1.25)
  layout.dispose()
  assert.equal(observed.size, 0)
  state.zoom = '200'
  window.dispatchEvent(new window.Event('resize'))
  assert.equal(scale(), 1.25)
})
