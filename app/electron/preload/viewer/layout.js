// @ts-check
// Explicit host slots are stable across changes to the engine's CSS.
export function slot(name) {
  const node = document.querySelector('[data-linkdesk="' + name + '"]')
  return node instanceof HTMLElement ? node : null
}

export function createLayout({ host, isMac, config, command, ready, current, observeSize }) {
  let lastInsets
  function layout() {
    const { live, state, top, bottom, barVisible, fit, zoom } = current()
    const screen = slot('screen')
    if (!screen) return
    screen.dataset.hosted = '1'
    const touch = screen.dataset.touch === 'true'
    const surface = slot('surface')
    const canvas = slot('picture')
    // CSS pixels before host zoom, regardless of how the engine sized the canvas.
    const box = canvas && getComputedStyle(canvas)
    const w = parseFloat(box?.width), h = parseFloat(box?.height)
    const adjust = live && !(touch && w > innerWidth + 1)
    screen.classList.toggle('zd-layout', adjust)
    screen.classList.toggle('zd-menu', barVisible)
    screen.style.setProperty('--zd-top', top + 'px')
    screen.style.setProperty('--zd-bottom', bottom + 'px')
    const scale = adjust && w && h ? (fit
      ? Math.min(state.adaptiveReduced || config.quality === 'save' ? 2 : 1, (innerWidth - 1) / w, Math.max(1, innerHeight - top - bottom - 1) / h)
      : Number(zoom) / 100) : 1
    // Leave the Mac menu accessible. Use the letterbox itself when the
    // window is tall enough to fit the entire toolbar above the picture.
    let gap = 10
    if (isMac && adjust && h) {
      const gutter = Math.max(0, (innerHeight - top - bottom - h * scale) / 2)
      const menu = Math.min(40, Math.max(16, Math.round(h * scale * .045)))
      gap = gutter >= 54 ? Math.min(10, Math.floor((gutter - 44) / 2)) : Math.ceil(gutter) + menu + 8
    }
    host.style.setProperty('--bar-gap', gap + 'px')
    screen.style.setProperty('--zd-panel-top', (top + gap + 54) + 'px')
    if (surface) surface.style.zoom = String(scale)
    screen.style.setProperty('--zd-pointer', String(1 / scale))
    // Keep transient panels out of the remote desktop's resolution negotiation.
    if (lastInsets !== top && ready()) {
      lastInsets = top
      void command('viewport', { top, bottom: 0 })
    }
  }
  let frame
  const observer = new ResizeObserver(() => {
    if (frame !== undefined) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      layout()
    })
  })
  observeSize(observer)
  window.addEventListener('resize', layout)
  let canvas
  function trackPicture() {
    const next = slot('picture')
    if (canvas === next) return
    if (canvas) observer.unobserve(canvas)
    canvas = next
    if (canvas) observer.observe(canvas)
  }
  function dispose() {
    window.removeEventListener('resize', layout)
    observer.disconnect()
    if (frame !== undefined) cancelAnimationFrame(frame)
  }
  return { layout, trackPicture, dispose }
}
