import assert from "node:assert/strict";
import { test } from "node:test";
import { createDesktopSurface } from "./desktopSurface.ts";

function fixture(pinchZoom = false) {
  const rect = { left: 0, top: 0, width: 400, height: 300 };
  const canvas = {
    style: {},
    getBoundingClientRect: () => ({ ...rect }),
  } as unknown as HTMLCanvasElement;
  const graphics = { style: {} } as HTMLCanvasElement;
  const marks = { style: {} } as HTMLElement;
  const viewport = { clientWidth: 400, clientHeight: 300 };
  const pending = new Map<number, () => void>();
  let frameId = 0;
  const surface = createDesktopSurface(
    () => ({ canvas, graphics, marks, overlay: null, pointer: null }),
    pinchZoom,
    {
      viewport: () => viewport,
      frame(run) {
        const id = frameId++;
        pending.set(id, run);
        return id;
      },
      cancel(id) {
        pending.delete(id);
      },
    },
  );
  return { surface, rect, viewport, pending, canvas, graphics, marks };
}

const remote = { w: 800, h: 600, scale: 2 };

test("touch zoom and pan honor a docked keyboard and reclamp on viewport changes", () => {
  const { surface, viewport, canvas, graphics, marks } = fixture(true);
  surface.resize(remote);
  const { touch } = surface;
  assert.ok(touch);
  surface.setBottomInset(80);
  touch.applyView(2, { x: -900, y: -900 });
  assert.deepEqual(touch.view(), {
    fit: 0.5,
    zoom: 2,
    pan: { x: -400, y: -380 },
  });
  assert.equal(graphics.style.transform, canvas.style.transform);
  assert.equal(marks.style.transform, canvas.style.transform);
  surface.setBottomInset(-20);
  assert.equal(touch.bottomInset?.(), 0);
  assert.equal(touch.view().pan.y, -300);
  viewport.clientHeight = 700;
  surface.layout();
  assert.equal(touch.view().pan.y, 0);
  touch.applyView(0, { x: -40, y: 30 });
  assert.deepEqual(touch.view(), { fit: 0.5, zoom: 1, pan: { x: 0, y: 0 } });
});

test("a desktop snaps fractional density rounding only when both dimensions agree", () => {
  const { surface, canvas } = fixture();
  assert.equal(surface.touch, null);
  surface.resize({ ...remote, w: 801, h: 599 });
  assert.equal(canvas.style.width, "400px");
  assert.equal(canvas.style.height, "300px");
  surface.resize({ ...remote, w: 801, h: 640 });
  assert.equal(canvas.style.width, "400.5px");
  assert.equal(canvas.style.height, "320px");
});

test("pointer rects are local to a surface and a geometry change invalidates the last read", () => {
  const left = fixture();
  const right = fixture();
  left.surface.resize(remote);
  right.surface.resize(remote);
  right.rect.left = 100;
  const project = ({ surface, canvas }: typeof left) =>
    surface.toRemotePoint(150, 30, canvas, false);
  assert.deepEqual(project(left), { x: 300, y: 60 });
  assert.deepEqual(project(right), { x: 100, y: 60 });
  right.rect.left = 180;
  right.surface.layout();
  assert.deepEqual(project(right), { x: 0, y: 60 });
  assert.deepEqual(right.surface.toRemotePoint(150, 30, right.canvas, true), {
    x: -60,
    y: 60,
  });
});

test("the surface coalesces cursor work and cancels it on unmount, including Strict Mode replay", () => {
  const { surface, pending } = fixture(true);
  const unmount = surface.mount();
  surface.resize(remote);
  surface.touch?.onCursor?.(10, 30, false);
  surface.clear();
  assert.equal(surface.size(), null);
  assert.equal(pending.size, 1);
  unmount();
  surface.clear();
  assert.equal(pending.size, 0);
  const cleanup = surface.mount();
  assert.equal(pending.size, 1);
  cleanup();
  assert.equal(pending.size, 0);
});
