import { HeldModifiers, modifierFlags } from "./heldModifiers.ts";
import { physicalCode, type physicalRoute } from "./keyRoute.ts";
import { macGestures } from "./macGestures.ts";
import { MacKeyboardTranslator, type TranslatedKey } from "./macKeys.ts";
import {
  type ClientMsg,
  clickCount,
  type MouseButton,
  mouseButtonBit,
  mouseButtonFromEvent,
  wheelFromEvent,
} from "./protocol.ts";
import {
  attachTouchGestures,
  type GestureDeps,
  type Point,
} from "./touchGestures.ts";

interface RemoteInput {
  send(msg: ClientMsg): void;
  toRemotePoint(x: number, y: number): Point;
  invalidatePointerRect(): void;
  keyRoute(): ReturnType<typeof physicalRoute>;
  takesGestures(): boolean;
  touch: Omit<GestureDeps, "send"> | null;
}

// CapsLock as an event reports it. A touch event has no `getModifierState`,
// and a release — the only key a touch sends here — ignores it anyway.
function capsOf(e: KeyboardEvent | MouseEvent | TouchEvent): boolean {
  return "getModifierState" in e && e.getModifierState("CapsLock");
}

// Each attachment owns its held keys, buttons and gestures. Only the route
// and display geometry can change without dropping the current interaction.
export function attachRemoteInput(
  el: HTMLElement,
  {
    send,
    toRemotePoint,
    invalidatePointerRect,
    keyRoute,
    takesGestures,
    touch,
  }: RemoteInput,
) {
  const events = el.ownerDocument.defaultView ?? window;
  // Track what's held so we can release it if focus/pointer leaves the surface,
  // avoiding keys/buttons that stick down on the remote host.
  const pressedButtons = new Set<MouseButton>();
  // Codes as *sent*, which is not the same as the codes typed: a translated
  // Command chord sends ControlLeft and swallows Meta, so releasing what was
  // typed would leave the guest holding a Control it was never told about.
  const pressedKeys = new Set<string>();
  // Command translation is always on. An installed app window or a tab with
  // Keyboard Lock can deliver browser-reserved chords and uses the same fixed
  // table. A windowed browser tab still keeps those keydowns before the page can
  // see them, but there is no client mode to toggle around that browser boundary.
  const macKeys = new MacKeyboardTranslator();
  // The physical modifiers, so one whose keyup the local system kept is
  // released on the next event that reports it up (see heldModifiers.ts).
  const heldModifiers = new HeldModifiers();

  const gestures = touch ? attachTouchGestures(el, { send, ...touch }) : null;
  const toRemote = (e: MouseEvent) => toRemotePoint(e.clientX, e.clientY);

  // The pointer's position as this event finds it. A press or a wheel sends
  // it first: a scroll, a reflow or a new composition can move the desktop
  // under a pointer that has not moved, and the remote would otherwise act at
  // the last position it was sent — or, over a composed canvas, the sender
  // would still judge the pointer by the gap or screen it was last over.
  const moveTo = (e: MouseEvent) => {
    const { x, y } = toRemote(e);
    // Keep the gesture cursor in sync with real mouse input on hybrid
    // touch+mouse devices.
    gestures?.notePointer(x, y);
    send({ type: "mouseMove", x, y });
  };

  // A button held on the remote that this event reports up. Its mouseup went
  // elsewhere: a system window can take the release without the page losing
  // focus, so neither the window's mouseup nor the overlay's blur saw it.
  // Released before the event that exposed it, as a lapsed modifier is.
  const releaseLiftedButtons = (e: MouseEvent) => {
    for (const button of pressedButtons) {
      if ((e.buttons & mouseButtonBit(button)) === 0) {
        pressedButtons.delete(button);
        send({ type: "mouseButton", button, pressed: false, clicks: 1 });
      }
    }
  };

  // On the window, for a held drag: a browser hit-tests every mousemove — a
  // mouse gets no implicit capture, as a touch does — so a drag that leaves
  // the overlay, over the toolbar or past the window onto the next screen, is
  // delivered to whatever is under it, and only the window sees them all. A
  // move with nothing held is the overlay's own: a hover elsewhere on the page
  // is not the remote's.
  const onMouseMove = (e: MouseEvent) => {
    if (pressedButtons.size === 0 && !el.contains(e.target as Node | null)) {
      return;
    }
    releaseLiftedButtons(e);
    releaseLapsedPointer(e);
    moveTo(e);
  };
  const onMouseDown = (e: MouseEvent) => {
    el.focus(); // take keyboard focus on pointer interaction
    releaseLiftedButtons(e);
    releaseLapsedPointer(e);
    const button = mouseButtonFromEvent(e.button);
    if (!button) {
      return;
    }
    pressedButtons.add(button);
    moveTo(e);
    send({
      type: "mouseButton",
      button,
      pressed: true,
      clicks: clickCount(e.detail),
    });
  };
  // Release on window so a press that ends outside the overlay still reports
  // the button up. Only buttons we saw pressed on the surface are released.
  const onMouseUp = (e: MouseEvent) => {
    const button = mouseButtonFromEvent(e.button);
    if (!button || !pressedButtons.delete(button)) {
      return;
    }
    releaseLapsedPointer(e);
    send({
      type: "mouseButton",
      button,
      pressed: false,
      clicks: clickCount(e.detail),
    });
  };
  const trackpad = macGestures(send);
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    releaseLiftedButtons(e);
    releaseLapsedPointer(e);
    moveTo(e);
    if (takesGestures() && trackpad.wheel(e, heldModifiers.holds("control"))) {
      return;
    }
    // Chrome 151 and later mark a trackpad's coasting after the fingers lift
    // `momentum`; no other browser says where they lifted, and there the
    // coasting goes as more of the glide. Read ahead of the notch test: a
    // coasting is never a wheel's notch, whatever its legacy delta says.
    const momentum = (e as WheelEvent & { momentum?: boolean }).momentum;
    if (
      momentum === true &&
      e.deltaMode === WheelEvent.DOM_DELTA_PIXEL &&
      takesGestures()
    ) {
      send({ type: "coast", dx: e.deltaX, dy: e.deltaY });
    } else {
      send({ type: "wheel", ...wheelFromEvent(e) });
    }
  };
  const onContextMenu = (e: MouseEvent) => e.preventDefault();
  // WebKit's page zoom, which it fires as non-standard `gesture*` events that
  // `touch-action: none` does not always reach. Refused on this element and
  // not on the document: the desktop is the only surface with a zoom of its
  // own, and everywhere else the browser's is the way back out of iOS's
  // focus zoom. These are separate from the touch events the gesture layer
  // reads, so refusing them costs its pinch nothing.
  //
  // On a Mac, where no touch makes them, they are a trackpad's pinch and
  // rotation, which a session that takes gestures is sent.
  const onGesture = (e: Event) => {
    e.preventDefault();
    if (takesGestures() && navigator.maxTouchPoints === 0) {
      trackpad.webkit(e as Event & { scale?: number; rotation?: number });
    }
  };
  // A finger takes keyboard focus exactly as a mouse press does. It cannot
  // arrive through the compatibility mouse events: the gesture layer
  // preventDefaults every touch, so the browser never synthesises them, and
  // on a tablet the overlay then stayed unfocused with a hardware keyboard
  // typing into nothing while the gestures themselves worked.
  const onTouchStart = (e: TouchEvent) => {
    el.focus({ preventScroll: true });
    releaseLapsedPointer(e);
  };
  // A hardware keyboard's modifiers ride touches too, and the gesture layer
  // turns fingers into mouse events without reading them.
  const onTouchFlags = (e: TouchEvent) => releaseLapsedPointer(e);
  // Release everything still held so nothing sticks on the remote when focus
  // leaves the surface.
  const releaseKeys = () => {
    for (const code of pressedKeys) {
      // caps is irrelevant on release: the backend releases the keysym it
      // recorded at press time.
      send({ type: "key", code, pressed: false, caps: false });
    }
    pressedKeys.clear();
    // After the releases, not before: the translator holds no state the sweep
    // above needs, and resetting it first would say a chord is over while its
    // codes are still going out.
    macKeys.reset();
    heldModifiers.clear();
  };
  const releaseAll = () => {
    releaseKeys();
    for (const button of pressedButtons) {
      // A sweep, not a gesture: one click is what an unclick is worth.
      send({ type: "mouseButton", button, pressed: false, clicks: 1 });
    }
    pressedButtons.clear();
    gestures?.release();
    // A WebKit gesture whose end went elsewhere, as when the window loses focus.
    trackpad.release();
  };
  // Every key goes through the Command translator, which is a pass-through
  // unless this is a Mac host driving a non-Mac guest. `pressedKeys` follows what
  // it emits rather than what arrived, so releaseAll can undo a chord the guest
  // was told about in different codes than the user typed.
  //
  // Taken apart from the DOM event so the translation and the held-key
  // bookkeeping have one home. In an installed app window the chords a normal
  // browser tab keeps — ⌘W, ⌘T and the rest — arrive here as ordinary key events.
  const sendWire = (translated: TranslatedKey[]) => {
    for (const key of translated) {
      // The code on the wire, which on a PC keyboard driving a Mac is not the
      // code that was typed: the left Alt key is Command there
      // (altAsCommand.ts). `pressedKeys` follows the substitution for the same
      // reason it follows the translator — a sweep must release what the
      // remote was told about.
      const wire = physicalCode(key.code, keyRoute());
      if (key.pressed) {
        pressedKeys.add(wire);
      } else {
        pressedKeys.delete(wire);
      }
      send({ type: "key", ...key, code: wire });
    }
  };
  const emitKey = (
    code: string,
    pressed: boolean,
    caps: boolean,
    meta: boolean,
  ) => {
    sendWire(
      macKeys.translate(
        { code, pressed, caps, meta },
        keyRoute() === "commandToControl",
      ),
    );
  };
  // A lapsed modifier goes out as the keyup it stands in for, through the
  // translator, so a translated Command lifts its synthetic Control with it.
  // Before the event that exposed it: the click or key that follows must not
  // arrive wearing a modifier nobody is holding.
  const releaseLapsed = (
    lapsed: string[],
    e: KeyboardEvent | MouseEvent | TouchEvent,
  ) => {
    for (const code of lapsed) {
      emitKey(code, false, capsOf(e), e.metaKey);
    }
  };
  // A pointer event's flags end a Command the translator still holds as well
  // (a key event's are read inside `translate`), for the same reason and in
  // the same place: before the click or scroll that exposed it.
  const releaseLapsedPointer = (e: MouseEvent | TouchEvent) => {
    releaseLapsed(heldModifiers.lapsed(modifierFlags(e)), e);
    sendWire(macKeys.lapse(e.metaKey, capsOf(e)));
  };
  const sendTranslated = (e: KeyboardEvent, pressed: boolean) => {
    e.preventDefault();
    releaseLapsed(heldModifiers.key(e.code, pressed, modifierFlags(e)), e);
    emitKey(e.code, pressed, e.getModifierState("CapsLock"), e.metaKey);
  };
  const onKeyDown = (e: KeyboardEvent) => sendTranslated(e, true);
  const onKeyUp = (e: KeyboardEvent) => sendTranslated(e, false);
  const onBlur = () => releaseAll();

  events.addEventListener("mousemove", onMouseMove);
  el.addEventListener("mousedown", onMouseDown);
  events.addEventListener("mouseup", onMouseUp);
  events.addEventListener("scroll", invalidatePointerRect, {
    capture: true,
    passive: true,
  });
  events.addEventListener("resize", invalidatePointerRect);
  el.addEventListener("wheel", onWheel, { passive: false });
  el.addEventListener("contextmenu", onContextMenu);
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
    el.addEventListener(type, onGesture, { passive: false });
  }
  // Capture phase: the gesture listeners consume touches with
  // stopImmediatePropagation, which would skip a later bubble listener on
  // this same element.
  el.addEventListener("touchstart", onTouchStart, {
    capture: true,
    passive: true,
  });
  for (const type of ["touchmove", "touchend"] as const) {
    el.addEventListener(type, onTouchFlags, { capture: true, passive: true });
  }
  // Keyboard is scoped to the focused overlay (not window) so the remote
  // surface only grabs keys when the user is interacting with it.
  el.addEventListener("keydown", onKeyDown);
  el.addEventListener("keyup", onKeyUp);
  el.addEventListener("blur", onBlur);

  return {
    releaseKeys,
    localShortcut: () => macKeys.noteCommandUsedLocally(),
    detach() {
      // Let go of whatever the remote is holding while the listeners that would
      // have released it are still here: opening the menu is one of the ways
      // this teardown runs, and a key held into it would stick on the guest.
      releaseAll();
      gestures?.detach();
      events.removeEventListener("mousemove", onMouseMove);
      el.removeEventListener("mousedown", onMouseDown);
      events.removeEventListener("mouseup", onMouseUp);
      events.removeEventListener("scroll", invalidatePointerRect, {
        capture: true,
      });
      events.removeEventListener("resize", invalidatePointerRect);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("contextmenu", onContextMenu);
      for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
        el.removeEventListener(type, onGesture);
      }
      el.removeEventListener("touchstart", onTouchStart, { capture: true });
      for (const type of ["touchmove", "touchend"] as const) {
        el.removeEventListener(type, onTouchFlags, { capture: true });
      }
      el.removeEventListener("keydown", onKeyDown);
      el.removeEventListener("keyup", onKeyUp);
      el.removeEventListener("blur", onBlur);
    },
  };
}
