import type { DesktopConfig } from "./desktopContract.ts";
import {
  type ClientMsg,
  type ClipboardSnapshot,
  type ControlMsg,
  MAX_CLIPBOARD_BYTES,
  type RemoteClipboard,
} from "./protocol.ts";
import { after } from "./timer.ts";

const encoder = new TextEncoder();
const FETCH_TIMEOUT_MS = 5000;

export function overClipboardLimit(text: string): boolean {
  // UTF-8 takes at least one byte per UTF-16 code unit. Reject enormous
  // values without first allocating a second copy just to measure them.
  return (
    text.length > MAX_CLIPBOARD_BYTES ||
    encoder.encode(text).byteLength > MAX_CLIPBOARD_BYTES
  );
}

interface ClipboardHost {
  mode(): DesktopConfig["clipboard"];
  connected(): boolean;
  viewOnly(): boolean;
  focused(): boolean;
  send(
    msg: Extract<ClientMsg, { type: "clipboard" | "clipboardRequest" }>,
  ): void;
  observe(snapshot: ClipboardSnapshot, requested: boolean): void;
  publish(snapshot: RemoteClipboard | null): void;
  read(): Promise<string>;
  write(text: string): Promise<void>;
}

// The panel reads requested snapshots. Automatic sync mirrors only unsolicited
// pushes, and never an empty snapshot or the echo of our own send.
export function createDesktopClipboard(host: ClipboardHost, schedule = after) {
  type Waiter = (snapshot: ClipboardSnapshot | null) => void;
  const waiters = new Set<Waiter>();
  let lastFromRemote: string | null = null;
  let lastToRemote: string | null = null;
  let sequence = 0;
  let generation = 0;

  function settle(snapshot: ClipboardSnapshot | null) {
    for (const waiter of waiters) {
      waiter(snapshot);
    }
    waiters.clear();
  }

  function request(): Promise<ClipboardSnapshot | null> {
    if (!host.connected() || host.mode() === "off") {
      return Promise.resolve(null);
    }
    host.send({ type: "clipboardRequest" });
    return new Promise((resolve) => {
      const waiter: Waiter = (snapshot) => {
        cancel();
        resolve(snapshot);
      };
      const cancel = schedule(FETCH_TIMEOUT_MS, () => {
        waiters.delete(waiter);
        resolve(null);
      });
      waiters.add(waiter);
    });
  }

  function receive(msg: Extract<ControlMsg, { type: "clipboard" }>) {
    const { text, changedAtMs, requested, oversizedBytes, unconfirmed } = msg;
    const mode = host.mode();
    if (mode === "off") {
      if (requested) {
        settle(null);
      }
      return;
    }
    const snapshot = { text, changedAtMs, oversizedBytes, unconfirmed };
    host.observe(snapshot, requested);
    // Even two fetches of the same text must be distinguishable.
    host.publish({ ...snapshot, seq: ++sequence });
    if (requested) {
      settle(snapshot);
    } else if (mode === "auto" && text) {
      const echo = text === lastFromRemote || text === lastToRemote;
      lastFromRemote = text;
      if (!echo && !host.viewOnly()) {
        void host.write(text).catch(() => {});
      }
    }
  }

  function send(text: string) {
    if (host.mode() === "off" || overClipboardLimit(text)) {
      return;
    }
    // A pending focus read must not overwrite an explicit send or paste.
    generation++;
    lastToRemote = text;
    host.send({ type: "clipboard", text });
  }

  function canSync() {
    return (
      host.mode() === "auto" &&
      host.connected() &&
      host.focused() &&
      !host.viewOnly()
    );
  }

  async function focus() {
    // Focus and visibility events can start reads that finish out of order.
    const started = ++generation;
    if (!canSync()) {
      return;
    }
    let text: string;
    try {
      text = await host.read();
    } catch {
      return; // permission unavailable or declined
    }
    // A permission prompt can outlive the focused window, menu, clipboard
    // preference or connection that started this read.
    if (
      started !== generation ||
      !canSync() ||
      !text ||
      text === lastFromRemote ||
      text === lastToRemote
    ) {
      return;
    }
    send(text);
  }

  function disconnect() {
    generation++;
    settle(null);
  }

  function clear() {
    disconnect();
    lastFromRemote = null;
    lastToRemote = null;
    sequence = 0;
    host.publish(null);
  }

  return { request, send, receive, focus, disconnect, clear };
}
