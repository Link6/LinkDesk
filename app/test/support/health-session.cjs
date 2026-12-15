const assert = require('node:assert/strict')
const { setTimeout: delay } = require('node:timers/promises')

async function connectionHealth({ win, viewer, atHome, emulateMac, until, capture }) {
  const current = async () => (await atHome('window.desktop.snapshot()')).sessions[0]?.ping
  await until(() => viewer("return /ms$/.test(ui('ping').textContent) && ui('ping').offsetWidth > 0"), 'visible automatic TCPing')
  const initial = await current()
  assert.ok(initial.auto && initial.ms >= 0 && initial.samples.length === 1)
  assert.equal(initial.failures, 0)
  assert.ok(await viewer(`const r = ui('ping').getBoundingClientRect()
    return r.right <= navigator.windowControlsOverlay.getTitlebarAreaRect().width &&
      r.left > ui('identity').getBoundingClientRect().right && getComputedStyle(ui('ping')).webkitAppRegion === 'no-drag'`))
  await viewer("ui('ping').click()")
  assert.ok(await viewer("return !ui('health').hidden && ui('net-route').textContent === '主地址'"))
  await atHome('window.desktop.settings({autoPing:false})')
  await until(() => viewer("return ui('net-auto').textContent.includes('手动')"), 'manual only')
  for (let i = 2; i <= 4; ++i) {
    await viewer("ui('timing').click()")
    await until(() => viewer("return ui('net-data').querySelectorAll('circle').length === " + i), 'TCPing sample ' + i)
  }
  const result = await current()
  assert.equal(result.samples.length, 4)
  assert.ok(Number.isFinite(result.jitter) && result.avg >= 0 && result.max >= result.min)
  assert.deepEqual((await atHome('window.desktop.snapshot()')).recent[0].ping, result)
  await atHome('window.desktop.settings({autoPing:true})')
  await until(() => viewer("return ui('net-auto').textContent.includes('30')"), 'automatic enabled')
  await viewer("ui('hud-toggle').click()")
  assert.ok(await viewer("return ui('health-hud').offsetHeight && getComputedStyle(ui('health-hud')).pointerEvents === 'none'"))
  if (emulateMac) await capture(win, 'tcp-session')
  await viewer("ui('dismiss').click(); ui('keyboard').click()")
  assert.ok(await viewer("return ui('health-hud').offsetHeight === 0"))
  await viewer("ui('keyboard').click(); ui('ping').click(); ui('hud-toggle').click(); ui('dismiss').click()")
  assert.ok(await viewer("return ui('health-hud').hidden"))
}

async function checkMini({ win, viewer, until, fixture, sendControlC }) {
  win.focus()
  await until(() => viewer("return !ui('mini-cover').hidden && document.querySelector('.input-overlay').inert"), 'mini input guard')
  const point = await viewer("return {x:Math.round(innerWidth/2),y:Math.round(innerHeight * .73)}")
  function click(count) {
    for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({type, ...point, button:'left', clickCount:count})
  }
  fixture.keys.length = fixture.pointers.length = 0
  sendControlC(win)
  click(1)
  await delay(100)
  assert.equal(fixture.keys.length, 0)
  assert.equal(fixture.pointers.some(p => p.buttons), false)
  await viewer("ui('mini-lock').click()")
  await until(() => viewer("return ui('mini-cover').hidden && !document.querySelector('.input-overlay').inert"), 'mini input enabled')
  click(1)
  await until(() => fixture.pointers.some(p => p.buttons), 'unlocked click delivered')
  await viewer("ui('mini-lock').click()")
  await delay(100)
  fixture.pointers.length = 0
  click(1)
  click(2)
  await until(() => !win.isAlwaysOnTop(), 'local double click restore')
  assert.equal(fixture.pointers.some(p => p.buttons), false)
}
// Optional one-minute acceptance check against a real listening socket.
// Do not use simulated time or infer a successful check from a UI timer.
async function liveTimer({fixture, viewer, atHome, until}) {
  const read = async () => (await atHome('window.desktop.snapshot()')).sessions[0].ping
  await viewer("ui('ping').click();ui('timing').click()")
  await until(async () => !(await read()).checking && await viewer("return !ui('timing').disabled"), 'initial reading')
  const before = await read()
  const count = fixture.accepts
  assert.ok(before.auto && before.ms >= 0 && !before.error)
  await delay(29500)
  await until(async () => (await read()).samples.length === before.samples.length + 1, 'live timer')
  const after = await read()
  assert.equal(fixture.accepts, count + 1)
  assert.ok(after.at - before.at >= 29900 && Number.isFinite(after.ms))
  await until(async () => await viewer("return ui('net-data').querySelectorAll('circle').length") === after.samples.length, 'live chart')
  console.log('Automatic TCPing interval (ms)', after.at - before.at)
  await atHome('window.desktop.settings({autoPing:false})')
  await until(() => viewer("return ui('net-auto').textContent.includes('手动')"), 'live timer disabled')
  await delay(31500)
  assert.equal(fixture.accepts, count + 1)
  assert.equal((await read()).at, after.at)
  await atHome('window.desktop.settings({autoPing:true})')
  await until(async () => fixture.accepts === count + 2 && (await read()).at > after.at, 'live timer restarted')
  await viewer("ui('dismiss').click()")
  console.log('PASS TCPing stopped for 31.5s and resumed on re-enable')
}

module.exports = { connectionHealth, checkMini, liveTimer }
