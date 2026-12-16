import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type ConnectionStatus,
  createDesktopConnection,
} from "./desktopConnection.ts";
import type { ClaimResult } from "./sessionClaim.ts";

class Socket {
  onopen?: () => void;
  onmessage?: (event: { data: unknown }) => void;
  onclose?: (event: { code: number }) => void;
  binaryType = "";
  closed = 0;
  close() {
    this.closed++;
  }
  drop(code = 1006) {
    this.onclose?.({ code });
  }
}

function fixture(tabDisplay: number | null = null) {
  const claims: { force: boolean; signal: AbortSignal }[] = [];
  const sessions: Socket[] = [];
  const displays: Socket[] = [];
  const frames: ArrayBuffer[] = [];
  const controls: string[] = [];
  const tabs: unknown[] = [];
  const statuses: ConnectionStatus[] = [];
  const clear: boolean[] = [];
  const state = {
    result: Promise.resolve<ClaimResult>({
      kind: "claimed",
      sessionId: "owner",
    }),
    error: null as string | null,
    failDisplay: false,
    unauthorized: 0,
    ended: 0,
    attached: 0,
    disconnected: 0,
    input: null as WebSocket | null,
    display: null as WebSocket | null,
    deadline: null as number | null,
  };
  let timer: { delay: number; run(): void } | null = null;
  const driver = createDesktopConnection({
    tabDisplay,
    claim(force, signal) {
      claims.push({ force, signal });
      return state.result;
    },
    tabId: async () => "my-tab",
    openSession(sessionId) {
      assert.equal(sessionId, "owner");
      const socket = new Socket();
      sessions.push(socket);
      return socket as unknown as WebSocket;
    },
    openDisplay(display, tab) {
      assert.equal(display, tabDisplay ?? 1);
      if (state.failDisplay) {
        throw new Error("display unavailable");
      }
      tabs.push(tab);
      const socket = new Socket();
      displays.push(socket);
      return socket as unknown as WebSocket;
    },
    input: (socket) => {
      state.input = socket;
    },
    display: (socket) => {
      state.display = socket;
    },
    attached: () => {
      state.attached++;
    },
    disconnected: () => {
      state.disconnected++;
    },
    control: (text) => controls.push(text),
    frame: (data) => frames.push(data),
    status: (value) => statuses.push(value),
    error: (reason) => {
      state.error = reason;
    },
    clear: (retrying) => clear.push(retrying),
    endPicture: () => {
      state.ended++;
    },
    unauthorized: () => {
      state.unauthorized++;
    },
    deadline: (at) => {
      state.deadline = at;
    },
    schedule(delay, run) {
      assert.equal(timer, null);
      timer = { delay, run };
      return () => {
        timer = null;
      };
    },
  });
  async function tick() {
    const next = timer;
    assert.ok(next);
    timer = null;
    next.run();
    await Promise.resolve();
    return next.delay;
  }
  return {
    driver,
    claims,
    sessions,
    displays,
    frames,
    controls,
    tabs,
    statuses,
    state,
    clear,
    tick,
    pending: () => timer !== null,
  };
}

test("a later start owns both sockets and superseded callbacks cannot reach the desktop", async () => {
  const f = fixture();
  const oldAttempt = f.driver.start(false);
  await f.driver.start(true);
  await oldAttempt;
  assert.ok(f.claims[0].signal.aborted);
  assert.equal(f.sessions.length, 1);
  assert.equal(f.claims[1].force, true);
  assert.deepEqual(f.tabs, [null]);
  const [session] = f.sessions;
  const [display] = f.displays;
  assert.equal(display.binaryType, "arraybuffer");
  await f.driver.start(false);
  assert.equal(session.closed, 1);
  assert.equal(display.closed, 1);
  session.onopen?.();
  session.onmessage?.({ data: "stale" });
  display.onmessage?.({ data: new ArrayBuffer(2) });
  session.drop(4001);
  display.drop();
  assert.equal(f.statuses.at(-1), "connecting");
  assert.equal(f.pending(), false);
  assert.equal(f.state.input, f.sessions[1]);
  assert.equal(f.state.display, f.displays[1]);
  assert.deepEqual(f.controls, []);
  assert.deepEqual(f.frames, []);
  assert.equal(f.state.disconnected, 1);
});

test("either socket can drop first, one retry replaces the pair and only control resets backoff", async () => {
  const f = fixture();
  await f.driver.start(true);
  f.sessions[0].onopen?.();
  assert.equal(f.statuses.at(-1), "connected");
  f.displays[0].drop();
  assert.equal(f.sessions[0].closed, 1);
  f.sessions[0].drop();
  assert.equal(f.state.input, null);
  assert.equal(f.state.display, null);
  assert.equal(f.state.disconnected, 1);
  assert.equal(f.clear.at(-1), true);
  assert.equal(await f.tick(), 1000);
  assert.equal(f.claims[1].force, false);
  f.sessions[1].onopen?.();
  f.sessions[1].drop(4000);
  assert.equal(f.displays[1].closed, 1);
  f.displays[1].drop(4001);
  assert.equal(await f.tick(), 2000);
  f.sessions[2].onmessage?.({ data: "control" });
  f.displays[2].onmessage?.({ data: "layout" });
  f.displays[2].onmessage?.({ data: new ArrayBuffer(2) });
  assert.deepEqual(f.controls, ["control", "layout"]);
  assert.equal(f.frames.length, 1);
  f.driver.controlReceived();
  f.sessions[2].drop();
  assert.equal(await f.tick(), 1000);
  f.driver.dispose();
  assert.equal(f.state.input, null);
  assert.equal(f.state.display, null);
  assert.equal(f.state.deadline, null);
});

test("a display eviction waits for the session's takeover notice and never retries", async () => {
  const f = fixture();
  await f.driver.start(false);
  f.displays[0].drop(4001);
  assert.equal(f.sessions[0].closed, 0);
  f.sessions[0].drop(4001);
  assert.equal(f.statuses.at(-1), "takenOver");
  assert.equal(f.pending(), false);
  assert.equal(f.state.ended, 1);
  assert.equal(f.clear.at(-1), false);
});

test("tab release wins over a pending name lookup and over an automatic retry", async () => {
  const f = fixture(2);
  const pending = f.driver.start(false);
  f.driver.releaseTab();
  await pending;
  assert.equal(f.displays.length, 0);
  assert.equal(f.statuses.at(-1), "idle");
  await f.driver.start(true);
  assert.deepEqual(f.tabs, [{ id: "my-tab", takeover: true }]);
  assert.equal(f.claims.length, 0);
  assert.equal(f.state.input, f.displays[0]);
  assert.equal(f.statuses.at(-1), "connecting");
  f.displays[0].onmessage?.({ data: "accepted" });
  f.displays[0].onmessage?.({ data: "second" });
  assert.equal(f.state.attached, 1);
  assert.equal(f.statuses.at(-1), "connected");
  f.displays[0].drop();
  assert.equal(f.pending(), true);
  f.driver.releaseTab();
  assert.equal(f.pending(), false);
  assert.equal(f.state.input, null);
  assert.equal(f.statuses.at(-1), "idle");
});

test("display refusals have distinct terminal states and never claim a session", async () => {
  for (const [code, status] of [
    [4000, "unavailable"],
    [4001, "unavailable"],
    [4002, "unavailable"],
    [4003, "busy"],
    [4004, "takenOver"],
  ] as const) {
    const f = fixture(2);
    await f.driver.start(false);
    f.displays[0].drop(code);
    assert.equal(f.statuses.at(-1), status);
    assert.equal(f.state.error !== null, status === "unavailable");
    assert.equal(f.pending(), false);
    assert.equal(f.claims.length, 0);
    assert.equal(f.state.ended, 1);
    assert.equal(f.state.input, null);
  }
});

test("dispose cancels unresolved claims, retry timers and all late socket events", async () => {
  const f = fixture();
  f.state.result = Promise.resolve({ kind: "unauthorized" });
  const attempt = f.driver.start(false);
  f.driver.dispose();
  await attempt;
  assert.ok(f.claims[0].signal.aborted);
  assert.equal(f.state.unauthorized, 0);
  await f.driver.start(false);
  assert.equal(f.claims.length, 1);
  const g = fixture();
  await g.driver.start(false);
  g.sessions[0].drop();
  assert.ok(g.pending());
  g.driver.dispose();
  g.sessions[0].drop(4001);
  assert.equal(g.pending(), false);
  assert.equal(g.statuses.at(-1), "reconnecting");
  assert.equal(g.state.deadline, null);
});

test("an outage retries until a definite gateway answer stops it", async () => {
  for (const kind of ["busy", "stale", "failed", "unauthorized"] as const) {
    const f = fixture();
    f.state.result = Promise.resolve({ kind: "retry", reason: "offline" });
    await f.driver.start(false);
    for (let n = 0; n < 5; n++) {
      await f.tick();
    }
    assert.equal(f.state.error, "offline");
    f.state.result = Promise.resolve({ kind, reason: "stop" });
    await f.tick();
    assert.equal(f.pending(), false);
    assert.equal(f.clear.at(-1), false);
    if (kind === "unauthorized") {
      assert.equal(f.state.unauthorized, 1);
    } else {
      assert.equal(f.statuses.at(-1), kind);
      assert.equal(f.state.error, kind === "busy" ? null : "stop");
    }
  }
});

test("a failure opening the second socket disposes the first and permits a clean retry", async () => {
  const f = fixture();
  f.state.failDisplay = true;
  await f.driver.start(false);
  assert.equal(f.sessions[0].closed, 1);
  assert.equal(f.state.input, null);
  assert.equal(f.driver.sessionId, null);
  assert.equal(f.state.error, "display unavailable");
  assert.equal(f.statuses.at(-1), "failed");
  f.state.failDisplay = false;
  await f.driver.start(false);
  f.sessions[0].drop();
  assert.equal(f.pending(), false);
  assert.equal(f.state.error, null);
  assert.equal(f.state.input, f.sessions[1]);
});

test("repeated socket churn cannot replace a peer, duplicate retries or resurrect old displays", async () => {
  const first = fixture();
  const peer = fixture();
  await Promise.all([first.driver.start(false), peer.driver.start(false)]);
  peer.sessions[0].onopen?.();
  const cycles = 2048;
  for (let index = 0; index < cycles; index++) {
    const before = first.sessions[index];
    const picture = first.displays[index];
    before.onopen?.();
    first.driver.controlReceived();
    if (index % 2 === 0) {
      picture.drop();
    }
    before.drop();
    assert.equal(await first.tick(), 1000);
    before.drop(4001);
    picture.drop();
    picture.onmessage?.({ data: "late" });
    assert.equal(first.pending(), false);
    assert.equal(first.state.input, first.sessions[index + 1]);
    assert.equal(first.state.display, first.displays[index + 1]);
    assert.equal(peer.state.input, peer.sessions[0]);
  }
  assert.equal(first.claims.length, cycles + 1);
  assert.equal(first.state.disconnected, cycles);
  assert.equal(first.controls.length, 0);
  assert.equal(peer.claims.length, 1);
  assert.equal(peer.state.disconnected, 0);
  assert.deepEqual(peer.statuses, ["connecting", "connected"]);
  first.driver.dispose();
  peer.driver.dispose();
  assert.equal(first.state.disconnected, cycles + 1);
  assert.equal(peer.state.disconnected, 1);
});
