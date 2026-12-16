// @ts-check
/** @typedef {Partial<Pick<Electron.Display, 'bounds' | 'workArea'>>} DisplayArea */

// Electron returns window bounds and display work areas in the same DIP space.
// Multiplying either one by scaleFactor would break mixed-DPI layouts.
/** @param {Electron.Rectangle | undefined} rect */
function usable(rect) {
  return rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) &&
    rect.width > 0 && rect.height > 0
}

/** @param {DisplayArea | undefined} display */
function workArea(display) {
  if (!display) return
  if (usable(display.workArea)) return display.workArea
  if (usable(display.bounds)) return display.bounds
}

/** @param {number} a @param {number} length @param {number} b @param {number} span */
function overlap(a, length, b, span) {
  return Math.max(0, Math.min(a + length, b + span) - Math.max(a, b))
}

/** @param {Electron.Rectangle} bounds @param {DisplayArea[]} displays @param {DisplayArea} [primary] */
function fitBounds(bounds, displays, primary) {
  if (!usable(bounds)) return bounds
  const areas = (displays || []).map(workArea).filter(area => area !== undefined)
  const home = workArea(primary) || areas[0]
  if (!home) return bounds
  let best = home, largest = 0
  for (const area of areas.length ? areas : [home]) {
    const w = overlap(bounds.x, bounds.width, area.x, area.width)
    const h = overlap(bounds.y, bounds.height, area.y, area.height)
    // The 38 DIP caption can lose a few pixels to a window border. Leave
    // enough room beside the Windows caption buttons to grab and drag it.
    const caption = overlap(bounds.y, Math.min(bounds.height, 38), area.y, area.height)
    if (w >= Math.min(240, bounds.width) && h >= Math.min(96, bounds.height) &&
        caption >= Math.min(24, bounds.height)) return bounds
    if (w * h > largest) {
      best = area
      largest = w * h
    }
  }

  // Move as little as possible when a taskbar or DPI change hid the caption.
  // A window stranded on an unplugged display gets a fresh centered position.
  const width = Math.min(bounds.width, best.width)
  const height = Math.min(bounds.height, best.height)
  /** @param {number} origin @param {number} start @param {number} space */
  function position(origin, start, space) {
    return start + (largest ? Math.min(space, Math.max(0, origin - start)) : Math.floor(space / 2))
  }
  return {
    x: position(bounds.x, best.x, best.width - width),
    y: position(bounds.y, best.y, best.height - height),
    width, height
  }
}

/** @param {Pick<typeof import('electron'), 'screen' | 'BrowserWindow'>} api */
function watchDisplays({ screen, BrowserWindow }) {
  /** @type {Map<Electron.BrowserWindow, () => void>} */
  const deferred = new Map()
  /** @type {NodeJS.Timeout | undefined} */
  let timer

  // Do not unmaximize, show or focus a window to place it. Windows may have
  // already repaired its normal bounds by the time the user restores it.
  /** @param {Electron.BrowserWindow} win */
  function waitForNormal(win) {
    if (deferred.has(win)) return
    function detach() {
      win.removeListener('restore', schedule)
      win.removeListener('unmaximize', schedule)
      win.removeListener('leave-full-screen', schedule)
      win.removeListener('show', schedule)
      win.removeListener('closed', detach)
      deferred.delete(win)
    }
    win.on('restore', schedule)
    win.on('unmaximize', schedule)
    win.on('leave-full-screen', schedule)
    win.on('show', schedule)
    win.on('closed', detach)
    deferred.set(win, detach)
  }

  function check() {
    const displays = screen.getAllDisplays()
    if (!displays.length) return
    const primary = screen.getPrimaryDisplay()
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue
      if (win.isMinimized() || win.isFullScreen() || win.isMaximized() || !win.isVisible()) {
        waitForNormal(win)
        continue
      }
      deferred.get(win)?.()
      const current = win.getBounds()
      const next = fitBounds(current, displays, primary)
      // setBounds alone preserves the viewer's always-on-top and activation.
      if (current !== next && !win.isDestroyed()) win.setBounds(next)
    }
  }

  // A topology change can trigger a burst of metrics notifications. Read the
  // final layout only after the native window manager has settled.
  function schedule() {
    clearTimeout(timer)
    timer = setTimeout(check, 180)
  }
  /** @param {Electron.Event} _event @param {Electron.Display} _display @param {string[]} changes */
  function metrics(_event, _display, changes) {
    if (!changes || changes.some(key => ['bounds', 'workArea', 'scaleFactor', 'rotation'].includes(key))) schedule()
  }
  screen.on('display-removed', schedule)
  screen.on('display-metrics-changed', metrics)
  return () => {
    clearTimeout(timer)
    screen.removeListener('display-removed', schedule)
    screen.removeListener('display-metrics-changed', metrics)
    for (const detach of deferred.values()) detach()
  }
}

module.exports = { fitBounds, watchDisplays }
