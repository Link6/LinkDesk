import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createDesktopClipboard,
  overClipboardLimit,
} from "./desktopClipboard.ts";
import type { DesktopConfig } from "./desktopContract.ts";
import {
  type ClientMsg,
  MAX_CLIPBOARD_BYTES,
  type RemoteClipboard,
} from "./protocol.ts";

function message(text: string, requested = false) {
  return {
    type: "clipboard" as const,
    text,
    changedAtMs: 0,
    requested,
    oversizedBytes: null,
    unconfirmed: false,
  };
}

function fixture(read?: () => Promise<string>) {
  const state = {
    mode: "auto" as DesktopConfig["clipboard"],
    focus: true,
    viewOnly: false,
    connected: true,
    text: "local",
  };
  const sent: ClientMsg[] = [];
  const written: string[] = [];
  const snapshots: (RemoteClipboard | null)[] = [];
  const timeouts = new Set<() => void>();
  const clipboard = createDesktopClipboard(
    {
      mode: () => state.mode,
      viewOnly: () => state.viewOnly,
      focused: () => state.focus,
      connected: () => state.connected,
      read: read ?? (async () => state.text),
      write: async (text) => {
        written.push(text);
      },
      send: (msg) => sent.push(msg),
      observe: () => {},
      publish: (snapshot) => snapshots.push(snapshot),
    },
    (ms, run) => {
      assert.equal(ms, 5000);
      timeouts.add(run);
      return () => {
        timeouts.delete(run);
      };
    },
  );
  return { state, clipboard, sent, written, snapshots, timeouts };
}

test("a racing push cannot answer a panel request and requested text never mirrors automatically", async () => {
  const { clipboard, written, snapshots, timeouts } = fixture();
  const first = clipboard.request();
  const second = clipboard.request();
  clipboard.receive(message("remote"));
  assert.equal(timeouts.size, 2);
  clipboard.receive(message("reply", true));
  assert.equal(timeouts.size, 0);
  assert.equal((await first)?.text, "reply");
  assert.equal((await second)?.text, "reply");
  clipboard.receive(message("reply", true));
  assert.deepEqual(
    snapshots.map((s) => s?.seq),
    [1, 2, 3],
  );
  assert.deepEqual(written, ["remote"]);
});

test("timeout, disconnect and disabled sync settle outstanding reads", async () => {
  const { state, clipboard, timeouts, sent, snapshots, written } = fixture();
  const expired = clipboard.request();
  for (const run of timeouts) {
    run();
  }
  timeouts.clear();
  assert.equal(await expired, null);
  const interrupted = clipboard.request();
  clipboard.disconnect();
  assert.equal(await interrupted, null);
  const disabled = clipboard.request();
  state.mode = "off";
  clipboard.receive(message("answer", true));
  clipboard.receive(message("push"));
  assert.equal(await disabled, null);
  assert.equal(await clipboard.request(), null);
  clipboard.send("manual");
  await clipboard.focus();
  assert.equal(sent.length, 3);
  assert.equal(timeouts.size, 0);
  assert.deepEqual(snapshots, []);
  assert.deepEqual(written, []);
});

test("automatic sync suppresses echoes in both directions until the next target", async () => {
  const { state, clipboard, sent, written } = fixture();
  clipboard.send("local");
  clipboard.receive(message("local"));
  clipboard.receive(message(""));
  clipboard.receive(message("remote"));
  clipboard.receive(message("remote"));
  state.text = "remote";
  await clipboard.focus();
  assert.deepEqual(sent, [{ type: "clipboard", text: "local" }]);
  assert.deepEqual(written, ["remote"]);
  clipboard.clear();
  await clipboard.focus();
  assert.deepEqual(sent[1], { type: "clipboard", text: "remote" });
  state.mode = "manual";
  clipboard.receive(message("other"));
  state.text = "other";
  await clipboard.focus();
  assert.equal(sent.length, 2);
  assert.equal(written.length, 1);
});

test("only the latest focus read can send, even if it finishes first or finds no text", async () => {
  for (const text of ["new", ""]) {
    const reads: ((value: string) => void)[] = [];
    const { clipboard, sent } = fixture(
      () => new Promise((resolve) => reads.push(resolve)),
    );
    const first = clipboard.focus();
    const second = clipboard.focus();
    reads[1](text);
    await second;
    reads[0]("old");
    await first;
    assert.deepEqual(sent, text ? [{ type: "clipboard", text }] : []);
  }
});

test("an explicit send supersedes a pending focus read", async () => {
  const { clipboard, sent } = fixture();
  const read = clipboard.focus();
  clipboard.send("draft");
  await read;
  assert.deepEqual(sent, [{ type: "clipboard", text: "draft" }]);
});

test("a pending local read cannot outlive its permission, focus, menu or connection", async () => {
  for (const patch of [
    { mode: "off" },
    { focus: false },
    { viewOnly: true },
    { connected: false },
  ]) {
    const { state, clipboard, sent } = fixture();
    const read = clipboard.focus();
    Object.assign(state, patch);
    await read;
    assert.deepEqual(sent, []);
  }
  const { clipboard, sent } = fixture();
  const read = clipboard.focus();
  clipboard.clear();
  await read;
  assert.deepEqual(sent, []);
});

test("manual and automatic clipboard transfers share the UTF-8 byte limit", async () => {
  const exact = `${"好".repeat(Math.floor(MAX_CLIPBOARD_BYTES / 3))}ab`;
  assert.equal(overClipboardLimit(exact), false);
  const { state, clipboard, sent } = fixture();
  state.text = `${exact}c`;
  clipboard.send(state.text);
  await clipboard.focus();
  assert.deepEqual(sent, []);
});
