import {
  applyCursorCss,
  cursorImage,
  MIN_POINTER_CSS_PX,
  type RemoteCursor,
  unownedCursor,
} from "./cursorCss.ts";
import { desktopCanvasGeometry } from "./desktopCanvas.ts";
import type { RemoteSize } from "./displayPresentation.ts";
import { desktopViewport } from "./linkDesk.ts";
import { createRectCache, type RectCache } from "./pointerRect.ts";
import type { ControlMsg } from "./protocol.ts";
import { remotePoint } from "./remotePoint.ts";
import {
  type GestureDeps,
  MAX_ZOOM,
  MIN_ZOOM,
  type Point,
} from "./touchGestures.ts";

interface SurfaceElements {
  canvas: HTMLCanvasElement | null;
  graphics: HTMLCanvasElement | null;
  marks: HTMLElement | null;
  overlay: HTMLElement | null;
  pointer: HTMLImageElement | null;
}

const browser = {
  viewport: (): Pick<HTMLElement, "clientWidth" | "clientHeight"> =>
    document.documentElement,
  frame: (run: () => void) => requestAnimationFrame(run),
  cancel: (id: number) => cancelAnimationFrame(id),
};

// The touch view transform: the pinch zoom and pan offset the
// gestures drive, layered on top of the fit-to-width base scale. One object
// per hook instance, mutated in place; applyCanvasCss clamps it on every
// repaint (a framebuffer resize or viewport rotation can strand a stale pan).
interface TouchViewState {
  zoom: number;
  pan: Point;
}

// Touch base scale: scale the desktop down (never up) to fit the viewport
// width.
function touchFitScale(size: RemoteSize, width: number): number {
  return Math.min(width / size.w, 1);
}

// Push the pointer state to the DOM: the CSS cursor on the input overlay (it
// tracks the hardware pointer with no lag) and the image element the touch
// gesture layer's virtual pointer rides on. `touchAt` is that virtual position
// in remote pixels, null while a hardware mouse is driving.
function paintCursor(
  els: SurfaceElements,
  size: RemoteSize | null,
  remote: RemoteCursor | null,
  touchAt: Point | null,
  pointerRectCache: RectCache,
) {
  const image = cursorImage(remote);
  // Through the shared rect cache: this is the same measurement the pointer
  // mapping needs, and a gesture frame that wrote canvas styles pays for at
  // most one layout flush between the two of them.
  const rect = els.canvas ? pointerRectCache.read(els.canvas) : undefined;
  // The desktop's on-screen scale, framebuffer pixels to CSS pixels: both
  // pointers are sized through it. 1:1 until the first resize names a size.
  const view = rect && size && size.w > 0 ? rect.width / size.w : 1;
  // What one cursor-image pixel covers on screen. A point-sized image (Apple's
  // density-independent pixmaps) follows the desktop's points, so it keeps its
  // size when the framebuffer goes Retina; a framebuffer-pixel image follows
  // the pixels it was cut from.
  const points = view * (size?.scale ?? 1);
  const imageView = image?.pointSized ? points : view;
  if (els.overlay) {
    // The hardware pointer is never hidden: with no shape handed over it wears
    // the X. The virtual pointer below is: it would sit on a pointer the
    // remote drew itself.
    if (image) {
      applyCursorCss(els.overlay, image, imageView);
    } else {
      applyCursorCss(els.overlay, unownedCursor(), points);
    }
  }
  const pointer = els.pointer;
  if (!pointer) {
    return;
  }
  if (!image || !touchAt || !rect || !size || size.w <= 0) {
    pointer.style.display = "none";
    return;
  }
  // `view` places the virtual pointer on its remote position and sizes it to
  // match the desktop under it, floored at a minimum size so it stays visible
  // when the desktop is scaled down to fit.
  //
  // The floor is an on-screen size, not one CSS pixel per cursor pixel: pinning
  // a 2x shape to 1:1 drew a pointer several times the size of everything
  // around it on a phone.
  const extent = Math.max(image.w, image.h);
  const draw =
    extent > 0 ? Math.max(imageView, MIN_POINTER_CSS_PX / extent) : imageView;
  if (pointer.src !== image.url) {
    pointer.src = image.url;
  }
  pointer.style.width = `${image.w * draw}px`;
  pointer.style.height = `${image.h * draw}px`;
  pointer.style.transform = `translate3d(${
    rect.left + touchAt.x * view - image.hx * draw
  }px, ${rect.top + touchAt.y * view - image.hy * draw}px, 0)`;
  pointer.style.display = "block";
}

// Layout, gesture bounds and pointer projection must all read the same view.
// State belongs to this surface, not the socket, which can reconnect, or a
// particular canvas, which may be replaced together with its painter.
export function createDesktopSurface(
  elements: () => SurfaceElements,
  pinchZoom: boolean,
  env = browser,
) {
  const pointerRectCache = createRectCache(env.frame);
  const view: TouchViewState = { zoom: 1, pan: { x: 0, y: 0 } };
  let size: RemoteSize | null = null;
  let bottomInset = 0;
  let remote: RemoteCursor | null = null;
  let touchAt: Point | null = null;
  let mounted = false;
  let frame: number | null = null;

  // The canvas bitmap remains the full remote framebuffer; only its CSS box is
  // sized here, in the remote's own points. This is the same high-density canvas
  // split used by ordinary DPR-aware renderers, except the guest has already drawn
  // the high-density pixels, so the 2D context needs no scale transform.
  function applyCanvasCss() {
    const { canvas, graphics, marks } = elements();
    if (!canvas || !size) {
      return;
    }
    const box = (w: number, h: number, transform?: string) => {
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      if (transform !== undefined) {
        canvas.style.transform = transform;
        // The pipeline's canvas fills the surface, which is this canvas's box
        // before its transform: so it is moved the same way, and so is the layer
        // of wlshare's marks (regionMarks.ts).
        if (graphics) {
          graphics.style.transform = transform;
        }
        if (marks) {
          marks.style.transform = transform;
        }
      }
    };
    // Every write below moves or resizes the canvas box, and a pointer event in
    // the same frame must not map through the box it replaced.
    pointerRectCache.invalidate();
    const { clientWidth, clientHeight } = env.viewport();
    if (pinchZoom) {
      // Touch: fit-to-width base scale with the pinch zoom on top;
      // the pan offset (≤ 0 per axis) slides the scaled desktop under the
      // viewport. Zoom and pan are clamped here — the one place every repaint
      // funnels through — and the clamped values are written back so gesture
      // math continues from what is actually on screen.
      const vw = clientWidth;
      // bottomInset (the docked soft keyboard's height) shrinks the usable
      // height, so the desktop can pan up until its bottom rests just above the
      // keyboard instead of being pinned under it.
      const vh = Math.max(1, clientHeight - bottomInset);
      view.zoom = Math.min(Math.max(view.zoom, MIN_ZOOM), MAX_ZOOM);
      const scale = touchFitScale(size, clientWidth) * view.zoom;
      const w = size.w * scale;
      const h = size.h * scale;
      view.pan = {
        x: Math.min(Math.max(view.pan.x, Math.min(0, vw - w)), 0),
        y: Math.min(Math.max(view.pan.y, Math.min(0, vh - h)), 0),
      };
      box(w, h, `translate3d(${view.pan.x}px, ${view.pan.y}px, 0)`);
      return;
    }
    let { w, h } = desktopCanvasGeometry(size, size.scale).layout;
    // When the remote matched the viewport (dynamic resize), snap to it
    // exactly so fractional-dpr rounding can't spawn phantom scrollbars. The
    // ≤1px scale this introduces is imperceptible.
    const { w: vw, h: vh } = desktopViewport(clientWidth, clientHeight);
    if (Math.abs(w - vw) <= 1 && Math.abs(h - vh) <= 1) {
      w = vw;
      h = vh;
    }
    box(w, h);
  }

  // Cursor updates read the rect after the last layout write for the frame.
  function syncCursor() {
    if (!mounted || frame !== null) {
      return;
    }
    frame = env.frame(() => {
      frame = null;
      paintCursor(elements(), size, remote, touchAt, pointerRectCache);
    });
  }

  function layout() {
    applyCanvasCss();
    syncCursor();
  }

  const touch: Omit<GestureDeps, "send"> | null = pinchZoom
    ? {
        remoteSize: () => size,
        view: () => ({
          fit: size ? touchFitScale(size, env.viewport().clientWidth) : 1,
          zoom: view.zoom,
          pan: view.pan,
        }),
        applyView(zoom, pan) {
          view.zoom = zoom;
          view.pan = pan;
          layout();
        },
        bottomInset: () => bottomInset,
        onCursor(x, y, real) {
          // A hardware mouse already has a CSS cursor.
          touchAt = real ? null : { x, y };
          syncCursor();
        },
      }
    : null;

  return {
    mount() {
      mounted = true;
      // The overlay needs an initial pointer before the first control message.
      syncCursor();
      return () => {
        mounted = false;
        if (frame !== null) {
          env.cancel(frame);
        }
        frame = null;
        pointerRectCache.invalidate();
      };
    },
    size: () => size,
    layout,
    resize(next: RemoteSize) {
      size = next;
      layout();
    },
    clear() {
      size = null;
      pointerRectCache.invalidate();
      // The next engine may draw its own cursor. A reattachment to
      // the same engine receives its shape again.
      remote = null;
      touchAt = null;
      syncCursor();
    },
    cursor(msg: Extract<ControlMsg, { type: "cursor" }>) {
      // The engine hands over the pointer shape, which means its server is
      // not drawing one — from here the browser owns pointer rendering. A
      // null image is the remote hiding it; fallbackCursor stands in.
      remote = {
        image: msg.image
          ? {
              url: `data:image/png;base64,${msg.image}`,
              hx: msg.hx,
              hy: msg.hy,
              w: msg.w,
              h: msg.h,
              pointSized: msg.pointSized,
            }
          : null,
      };
      syncCursor();
    },
    setBottomInset(px: number) {
      // The docked keyboard covers the bottom of the visible touch area.
      bottomInset = Math.max(0, px);
      layout();
    },
    touch,
    invalidatePointerRect: pointerRectCache.invalidate,
    toRemotePoint(x: number, y: number, overlay: HTMLElement, beside: boolean) {
      return remotePoint(
        x,
        y,
        pointerRectCache.read(elements().canvas ?? overlay),
        size,
        beside,
      );
    },
  };
}
