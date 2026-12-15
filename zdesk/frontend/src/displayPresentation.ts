import { desktopCanvasGeometry } from "./desktopCanvas.ts";
import type { DesktopPainter } from "./desktopPainter.ts";
import { type MosaicView, mosaicDensity, mosaicView } from "./mosaic.ts";
import type { ControlMsg, HoldCause, MosaicRegion } from "./protocol.ts";

export interface RemoteSize {
  w: number;
  h: number;
  // Remote framebuffer pixels per point, independent of host density.
  scale: number;
}

interface Display {
  painter(): Pick<DesktopPainter, "resize" | "setView" | "mark"> | null;
  pixelRatio(): number;
  // The worker survives effect reruns. Its old echoes must never be given
  // the same numbers as the next attachment's commands.
  nextId(): number;
  present(size: RemoteSize, view: MosaicView | null): void;
  oversize(cause: HoldCause | null): void;
  unavailable(active: boolean): void;
}

// A size, its pointer mapping, and any notice covering it must become visible
// together, only after the painter has replaced the bitmap they describe.
export function createDisplayPresentation(display: Display) {
  let framebuffer: RemoteSize | null = null;
  let regions: MosaicRegion[] | null = null;
  // undefined means no mosaic message, null asks to drop a previous one.
  let staged: MosaicRegion[] | null | undefined;
  const pending = new Map<
    number,
    { size: RemoteSize; view: MosaicView | null }
  >();
  let lastResize = 0;
  let releaseAt: number | null = null;
  let availableAfter: number | null = null;

  function compose(resize: boolean) {
    if (!framebuffer) {
      return;
    }
    const view = regions
      ? mosaicView(regions, mosaicDensity(display.pixelRatio()))
      : null;
    const size = view
      ? { w: view.w, h: view.h, scale: view.scale }
      : framebuffer;
    const painter = display.painter();
    if (!painter) {
      display.present(size, view);
      return;
    }
    lastResize = display.nextId();
    pending.set(lastResize, { size, view });
    if (resize) {
      painter.resize(
        desktopCanvasGeometry(framebuffer, framebuffer.scale).bitmap,
        lastResize,
        view,
      );
    } else {
      // Recompose the current pixels without clearing the painter.
      painter.setView(view, lastResize);
    }
  }

  function resize({ w, h, scale }: RemoteSize) {
    if (staged !== undefined) {
      regions = staged;
      staged = undefined;
    }
    framebuffer = { w, h, scale: scale > 0 ? scale : 1 };
    compose(true);
  }

  function mosaic(msg: Extract<ControlMsg, { type: "mosaic" }>) {
    const next = msg.regions.length > 0 ? msg.regions : null;
    if (msg.resize) {
      staged = next;
      return;
    }
    staged = undefined;
    regions = next;
    compose(false);
  }

  function densityChanged() {
    if (regions) {
      compose(false);
    }
  }

  function resized(id: number) {
    const applied = pending.get(id);
    if (!applied) {
      return;
    }
    pending.delete(id);
    display.present(applied.size, applied.view);
    if (releaseAt !== null && id >= releaseAt) {
      releaseAt = null;
      display.oversize(null);
    }
  }

  function oversize(cause: HoldCause | null) {
    // Withdrawal follows the resize that brought the desktop back within
    // bounds. Keep input blocked while that resize is queued in the worker.
    if (!cause && pending.size) {
      releaseAt = lastResize;
    } else {
      releaseAt = null;
      display.oversize(cause);
    }
  }

  function unavailable(active: boolean) {
    const painter = display.painter();
    if (active || !painter) {
      availableAfter = null;
      display.unavailable(active);
    } else {
      availableAfter = display.nextId();
      painter.mark(availableAfter);
    }
  }

  function resetAvailability() {
    availableAfter = null;
    display.unavailable(false);
  }

  function reached(id: number) {
    if (id === availableAfter) {
      resetAvailability();
    }
  }

  function clear() {
    framebuffer = null;
    regions = null;
    staged = undefined;
    pending.clear();
    releaseAt = null;
  }

  return {
    resize,
    mosaic,
    densityChanged,
    resized,
    oversize,
    unavailable,
    resetAvailability,
    reached,
    clear,
  };
}
