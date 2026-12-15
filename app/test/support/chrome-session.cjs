const assert = require('node:assert/strict')

module.exports = async function checkChrome({win, viewer, emulateMac, atHome, until, capture}) {
  if (emulateMac) {
    win.setSize(1180, 710)
    await until(() => viewer("return innerWidth < 1185 && ui('bar').getBoundingClientRect().top > document.querySelector('.framebuffer').getBoundingClientRect().top + 26"), 'Mac menu clear of toolbar')
  }
  const geometry = () => viewer(`
    const r = id => ui(id).getBoundingClientRect()
    const caption = r('caption'), bar = r('bar')
    const screen = document.querySelector('.screen').getBoundingClientRect()
    return {height:caption.height, drag:getComputedStyle(ui('caption-row')).webkitAppRegion,
      title:ui('caption').querySelector('img').naturalWidth,
      top:screen.top, left:bar.left, right:innerWidth-bar.right, gap:bar.top-screen.top,
      glass:ui('bar').getRootNode().host.dataset.glass, color:getComputedStyle(ui('bar')).backgroundColor,
      blur:getComputedStyle(ui('bar')).backdropFilter}
  `)
  const before = await geometry()
  assert.ok(before.height >= 35 && before.height <= 42 && before.title > 0)
  assert.equal(before.drag,'drag')
  assert.equal(before.top, before.height)
  assert.ok(before.left > 0 && Math.abs(before.left - before.right) < 1 && before.gap > 0)
  assert.match(before.color, /^rgba/)
  assert.equal(before.glass, emulateMac ? 'contrast' : 'clear')
  if (emulateMac) await viewer("ui('collapse').click()")
  else {
    assert.equal(before.color, 'rgba(0, 0, 0, 0)')
    win.webContents.sendInputEvent({ type:'mouseMove', x:220, y:320 })
    await until(() => viewer("return ui('bar').hidden"), 'toolbar auto collapse')
    const normalWidth = await viewer('return innerWidth')
    const beforeBounds = win.getBounds()
    win.maximize()
    await until(async () => win.isMaximized() && await viewer('return navigator.windowControlsOverlay.visible') &&
      Math.abs((await viewer('return innerWidth')) - win.getContentSize()[0]) <= 1, 'native maximize')
    await viewer("return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
    assert.ok(await viewer(`const area = navigator.windowControlsOverlay.getTitlebarAreaRect()
      return area.width < innerWidth && ui('caption-row').offsetWidth <= area.width + 1 &&
        getComputedStyle(ui('handle')).webkitAppRegion === 'no-drag'`))
    win.unmaximize()
    await until(async () => !win.isMaximized() && Math.abs((await viewer('return innerWidth')) - normalWidth) <= 1, 'restore')
      .catch(async error => {
        console.error('Restore bounds', { beforeBounds, after:win.getBounds(), normalWidth, width:await viewer('return innerWidth') })
        throw error
      })
    win.minimize()
    await until(() => win.isMinimized(), 'native minimize')
    win.restore()
    await until(() => !win.isMinimized(), 'native restore')
    win.focus()
  }
  assert.equal((await geometry()).top, before.top)
  assert.ok(await viewer("return !ui('handle').hidden && ui('handle').getBoundingClientRect().bottom <= ui('caption').offsetHeight"))
  if (emulateMac) await capture(win,'viewer-folded')
  await viewer("ui('handle').click();ui('tools').click()")
  assert.ok(await viewer("return ui('sheet').getBoundingClientRect().top > ui('bar').getBoundingClientRect().bottom"))
  async function select(style) {
    await viewer("ui('glass').value='" + style + "';ui('glass').dispatchEvent(new Event('change',{bubbles:true}))")
    await until(async () => (await geometry()).glass === style &&
      (await atHome('window.desktop.snapshot()')).recent[0]?.options?.glass === style, 'saved background ' + style)
  }
  if (emulateMac) {
    await select('clear')
    await viewer("ui('dismiss').click()")
    await until(async () => (await geometry()).color === 'rgba(0, 0, 0, 0)', 'clear toolbar on Mac')
    await capture(win, 'viewer-clear')
    await viewer("ui('tools').click()")
    await select('frosted')
  } else {
    await select('frosted')
    await select('clear')
    await until(async () => (await geometry()).color === 'rgba(0, 0, 0, 0)', 'fully transparent')
    assert.equal((await geometry()).blur, 'none')
    await select('contrast')
  }
  await viewer("ui('dismiss').click()")
  if (emulateMac) {
    await until(async () => (await geometry()).blur.includes('blur('), 'frosted bar')
    assert.ok(await viewer("const r = document.querySelector('.framebuffer').getBoundingClientRect(); return ui('bar').getBoundingClientRect().top >= r.top + r.height * 36 / 900"))
    await capture(win, 'viewer-glass')
  }
}
