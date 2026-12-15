import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createDisplayPresentation,
  type RemoteSize,
} from "./displayPresentation.ts";
import type { HoldCause } from "./protocol.ts";

function fixture() {
  const sizes: RemoteSize[] = [];
  const resizes: number[] = [];
  const marks: number[] = [];
  const holds: (HoldCause | null)[] = [];
  const unavailable: boolean[] = [];
  let id = 0;
  let density = 1;
  const create = () =>
    createDisplayPresentation({
      painter: () => ({
        mark: (n) => marks.push(n),
        resize: (_bitmap, n) => resizes.push(n),
        setView: (_view, n) => resizes.push(n),
      }),
      pixelRatio: () => density,
      nextId: () => ++id,
      present: (size) => sizes.push(size),
      oversize: (cause) => holds.push(cause),
      unavailable: (active) => unavailable.push(active),
    });
  return {
    sizes,
    resizes,
    marks,
    holds,
    unavailable,
    create,
    density(value: number) {
      density = value;
    },
  };
}

const first = { w: 800, h: 600, scale: 1 };
const next = { w: 1600, h: 1200, scale: 2 };

test("an oversize notice waits for the resize that lifted it, and a renewed hold wins", () => {
  const { create, sizes, resizes, holds } = fixture();
  const display = create();
  display.oversize("size");
  display.resize(first);
  display.resize(next);
  display.oversize(null);
  assert.deepEqual(sizes, []);
  display.resized(resizes[0]);
  assert.deepEqual(holds, ["size"]);
  display.resized(resizes[1]);
  assert.deepEqual(holds, ["size", null]);
  assert.deepEqual(sizes, [first, next]);
  display.resize(first);
  display.oversize(null);
  display.oversize("size");
  display.resized(resizes[2]);
  assert.equal(holds.at(-1), "size");
});

test("a staged mosaic waits for the matching framebuffer and recomposes on density change", () => {
  const { create, density, resizes, sizes } = fixture();
  const display = create();
  display.resize(first);
  display.mosaic({
    type: "mosaic",
    resize: true,
    regions: [
      {
        pixels: { x: 0, y: 0, w: 1600, h: 1200 },
        points: { x: 0, y: 0, w: 800, h: 600 },
      },
    ],
  });
  display.densityChanged();
  assert.equal(resizes.length, 1);
  display.resize(next);
  density(2);
  display.densityChanged();
  display.mosaic({ type: "mosaic", resize: false, regions: [] });
  for (const seq of resizes) {
    display.resized(seq);
  }
  assert.deepEqual(sizes, [first, first, next, next]);
});

test("reconnecting and rebinding a surviving painter both invalidate stale echoes", () => {
  const { create, marks, resizes, unavailable, sizes } = fixture();
  const display = create();
  display.resize(first);
  display.clear();
  display.resized(resizes[0]);
  display.unavailable(false);
  display.unavailable(true);
  display.reached(marks[0]);
  assert.deepEqual(unavailable, [true]);
  const rebound = create();
  rebound.resize(next);
  rebound.unavailable(false);
  rebound.resized(resizes[0]);
  rebound.reached(marks[0]);
  assert.deepEqual(sizes, []);
  assert.deepEqual(unavailable, [true]);
  rebound.resized(resizes[1]);
  rebound.reached(marks[1]);
  assert.deepEqual(sizes, [next]);
  assert.deepEqual(unavailable, [true, false]);
});
