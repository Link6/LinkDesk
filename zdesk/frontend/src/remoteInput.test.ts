import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientMsg } from "./protocol.ts";
import { attachRemoteInput } from "./remoteInput.ts";

function overlay() {
  const events = new EventTarget();
  const el = Object.assign(new EventTarget(), {
    ownerDocument: { defaultView: events },
    contains: (node: EventTarget) => node === el,
    focus() {},
  });
  const sent: ClientMsg[] = [];
  const state = { remap: true, invalidations: 0 };
  const input = attachRemoteInput(el as unknown as HTMLElement, {
    send: (msg) => sent.push(msg),
    toRemotePoint: (x, y) => ({ x: x * 2, y: y * 2 }),
    invalidatePointerRect: () => {
      state.invalidations++;
    },
    keyRoute: () => (state.remap ? "altToCommand" : "native"),
    takesGestures: () => false,
    touch: null,
  });
  return { el, events, sent, state, input };
}

function dispatch(target: EventTarget, type: string, fields = {}) {
  const event = Object.assign(
    new Event(type, { cancelable: true }),
    {
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      getModifierState: () => false,
      clientX: 3,
      clientY: 5,
      button: 0,
      buttons: 1,
      detail: 1,
    },
    fields,
  );
  target.dispatchEvent(event);
  return event;
}

const move = { type: "mouseMove", x: 6, y: 10 };
const down = { type: "mouseButton", button: "left", pressed: true, clicks: 1 };
const up = { ...down, pressed: false };
const key = (code: string, pressed: boolean) => ({
  type: "key",
  code,
  pressed,
  caps: false,
});

test("releaseKeys lifts the wire code even when the route changes, and leaves a drag held", () => {
  const { el, sent, input, state } = overlay();
  dispatch(el, "mousedown");
  const event = dispatch(el, "keydown", { code: "AltLeft", altKey: true });
  assert.equal(event.defaultPrevented, true);
  state.remap = false;
  input.releaseKeys();
  dispatch(el, "keydown", { code: "AltLeft", altKey: true });
  dispatch(el, "blur");
  input.detach();
  assert.deepEqual(sent, [
    move,
    down,
    key("MetaLeft", true),
    key("MetaLeft", false),
    key("AltLeft", true),
    key("AltLeft", false),
    up,
  ]);
});

test("the next press releases lost modifiers before positioning and clicking", () => {
  const { el, sent, input } = overlay();
  dispatch(el, "keydown", { code: "ShiftLeft", shiftKey: true });
  dispatch(el, "mousedown", { detail: 2 });
  input.detach();
  assert.deepEqual(sent, [
    key("ShiftLeft", true),
    key("ShiftLeft", false),
    move,
    { ...down, clicks: 2 },
    up,
  ]);
});

test("only a held drag follows moves outside the overlay and a missed mouseup is recovered once", () => {
  const { el, events, sent, input } = overlay();
  dispatch(events, "mousemove");
  dispatch(el, "mousedown");
  dispatch(events, "mousemove", { clientX: -4 });
  dispatch(events, "mousemove", { buttons: 0 });
  dispatch(events, "mouseup", { buttons: 0 });
  input.detach();
  assert.deepEqual(sent, [move, down, { ...move, x: -8 }, up, move]);
});

test("detaching releases held input and removes the overlay and window listeners", () => {
  const { el, events, sent, input, state } = overlay();
  dispatch(events, "resize");
  dispatch(events, "scroll");
  dispatch(el, "mousedown");
  dispatch(el, "keydown", { code: "KeyC" });
  input.detach();
  dispatch(events, "resize");
  dispatch(events, "scroll");
  dispatch(el, "mousedown");
  dispatch(el, "keyup", { code: "KeyC" });
  dispatch(events, "mouseup");
  assert.deepEqual(sent, [
    move,
    down,
    key("KeyC", true),
    key("KeyC", false),
    up,
  ]);
  assert.equal(state.invalidations, 2);
});
