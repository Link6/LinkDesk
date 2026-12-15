// Shared by the profile reader and the sandboxed viewer.
const inputRules = require('./shortcuts.js')

function inputActions(isMac) {
  const command = isMac ? 'MetaLeft' : 'ControlLeft'
  const space = isMac ? ['ControlLeft'] : ['ControlLeft', 'MetaLeft']
  return {
    copy: ['复制', [command, 'KeyC']],
    paste: ['粘贴', [command, 'KeyV']],
    switch: ['切换应用', [isMac ? 'MetaLeft' : 'AltLeft', 'Tab']],
    search: ['搜索', ['MetaLeft', isMac ? 'Space' : 'KeyS']],
    language: ['切换输入法', [isMac ? 'ControlLeft' : 'MetaLeft', 'Space']],
    overview: isMac ? ['调度中心', ['ControlLeft', 'ArrowUp']] : ['任务视图', ['MetaLeft', 'Tab']],
    previous: ['上一桌面', [...space, 'ArrowLeft']],
    next: ['下一桌面', [...space, 'ArrowRight']],
    desktop: ['显示桌面', isMac ? ['MetaLeft', 'F3'] : ['MetaLeft', 'KeyD']],
    screenshot: ['截取区域', ['MetaLeft', 'ShiftLeft', isMac ? 'Digit4' : 'KeyS']],
    undo: ['撤销', [command, 'KeyZ']],
    redo: ['重做', isMac ? ['MetaLeft', 'ShiftLeft', 'KeyZ'] : ['ControlLeft', 'KeyY']],
    save: ['保存', [command, 'KeyS']],
    interrupt: ['终端中断', ['ControlLeft', 'KeyC']],
    ...(isMac ? {
      windows: ['应用窗口', ['ControlLeft', 'ArrowDown']],
      force: ['强制退出菜单', ['MetaLeft', 'AltRight', 'Escape']],
      lock: ['锁屏', ['ControlLeft', 'MetaLeft', 'KeyQ']]
    } : {
      start: ['开始菜单', ['MetaLeft']],
      secure: ['Ctrl+Alt+Del', ['ControlLeft', 'AltLeft', 'Delete']],
      lock: ['锁屏', ['MetaLeft', 'KeyL']]
    })
  }
}

function normalizeInput(value, isMac = true) {
  const actions = inputActions(isMac)
  const known = id => typeof id === 'string' && Object.hasOwn(actions, id)
  const fallback = ['copy', 'paste', 'switch', 'search', 'language', 'screenshot',
    isMac ? 'force' : 'secure', 'lock']
  const quick = Array.isArray(value?.quick) ? [...new Set(value.quick.filter(known))].slice(0, 8) : fallback
  const gestures = { left: 'next', right: 'previous', up: 'overview', down: 'switch' }
  for (const direction of Object.keys(gestures)) {
    const id = value?.gestures?.[direction]
    if (id === 'off' || known(id)) gestures[direction] = id
  }
  return {
    mode: ['office', 'developer', 'custom', 'native'].includes(value?.mode) ? value.mode : 'office',
    quick, bindings: inputRules.validateBindings(value?.bindings), gestures,
    gestureEnabled: value?.gestureEnabled === true
  }
}

function swipeDirection(x, y) {
  if (Math.abs(x) >= 56 && Math.abs(x) > Math.abs(y) * 1.3) return x > 0 ? 'right' : 'left'
  if (Math.abs(y) >= 56 && Math.abs(y) > Math.abs(x) * 1.3) return y > 0 ? 'down' : 'up'
}

// A submitted draft is discarded only after the gateway confirms the send.
// A missing callback, timeout, or void return cannot imply success.
async function submitInputText(text, sendText) {
  if (!text) return { error: '请先输入文字' }
  if (!sendText) return { error: '此会话暂不支持文字发送' }
  try {
    const result = await sendText(text)
    if (result === true || result?.ok === true) return { ok: true }
    if (typeof result?.error === 'string' && result.error) return { error: result.error }
  } catch (error) {
    if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' && error.message) {
      return { error: error.message }
    }
  }
  return { error: '未收到发送确认，请检查远端并保留草稿' }
}

function installInputSwipes(win, surface, enabled, run, signal = undefined) {
  let start
  function centroid(touches) {
    const fingers = Array.from(touches)
    return {
      x: fingers.reduce((sum, item) => sum + item.clientX, 0) / fingers.length,
      y: fingers.reduce((sum, item) => sum + item.clientY, 0) / fingers.length
    }
  }
  function handle(event) {
    const count = event.touches.length
    if (!start) {
      if (!enabled() || event.target !== surface() || event.type !== 'touchstart' || count !== 3) return
      // End the two-finger stream before taking ownership through final lift.
      event.target.blur()
      event.target.focus({ preventScroll: true })
      start = centroid(event.touches)
    }
    event.preventDefault()
    event.stopImmediatePropagation()
    if (event.type === 'touchcancel' || count > 3) start.cancelled = true
    if (count === 3 && event.type === 'touchmove') {
      const now = centroid(event.touches)
      start.direction = swipeDirection(now.x - start.x, now.y - start.y)
    }
    if (!count) {
      const direction = !start.cancelled && start.direction
      start = undefined
      if (direction && enabled()) run(direction)
    }
  }
  win.addEventListener('blur', () => { start = undefined }, { signal })
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    win.addEventListener(type, handle, { capture: true, passive: false, signal })
  }
}

module.exports = { normalizeInput, inputActions, swipeDirection, submitInputText, installInputSwipes }
