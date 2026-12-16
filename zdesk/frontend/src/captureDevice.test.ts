import assert from "node:assert/strict";
import { test } from "node:test";
import { createCaptureDevice } from "./captureDevice.ts";

function fixture(url = () => "fixture") {
  type Start = Parameters<typeof createCaptureDevice>[0]["start"];
  const attempts: {
    events: Parameters<Start>[1];
    finish: () => Promise<void>;
    fail: (error: unknown) => Promise<void>;
    stopped: boolean;
  }[] = [];
  let timer: { delay: number; run: () => void } | undefined;
  const state = {
    plugged: false,
    streaming: false,
    error: null as string | null,
    available: false,
  };
  const device = createCaptureDevice(
    {
      url,
      start(_url, events) {
        return new Promise((resolve, reject) => {
          attempts.push({
            events,
            async finish() {
              resolve({
                stop: () => {
                  this.stopped = true;
                  events.onStopped(null);
                },
              });
            },
            async fail(reason) {
              reject(reason);
            },
            stopped: false,
          });
        });
      },
      unavailable: () => "unavailable",
      setAvailable: (value) => {
        state.available = value;
      },
      setPlugged: (value) => {
        state.plugged = value;
      },
      setStreaming: (value) => {
        state.streaming = value;
      },
      setError: (value) => {
        state.error = value;
      },
    },
    (delay, run) => {
      assert.equal(timer, undefined);
      timer = { delay, run };
      return () => {
        timer = undefined;
      };
    },
  );
  return { device, state, attempts, timer: () => timer };
}

test("reattachment shares one encoder check and an old completion releases only itself", async () => {
  const { device, state, attempts, timer } = fixture();
  device.configure(true);
  device.configure(true);
  assert.equal(attempts.length, 1);
  device.configure(false);
  device.configure(true);
  await attempts[1].finish();
  device.configure(true);
  assert.equal(attempts.length, 2);
  attempts[1].events.onStreaming(true);
  attempts[0].events.onCaptureError("stale");
  attempts[0].events.onStreaming(false);
  await attempts[0].finish();
  assert.equal(attempts[0].stopped, true);
  assert.deepEqual(state, {
    available: true,
    plugged: true,
    streaming: true,
    error: null,
  });
  device.stop();
  assert.equal(attempts[1].stopped, true);
  assert.equal(timer(), undefined);
});

test("a capture retry backs off until streaming and detachment cancels the next plug", async () => {
  const { device, attempts, timer } = fixture();
  device.configure(true);
  for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
    const attempt = attempts[attempts.length - 1];
    await attempt.finish();
    attempt.events.onStopped(null);
    const retry = timer();
    assert.equal(retry?.delay, delay);
    retry.run();
  }
  const attempt = attempts[attempts.length - 1];
  await attempt.finish();
  attempt.events.onStreaming(true);
  attempt.events.onStopped(null);
  assert.equal(timer()?.delay, 1000);
  device.configure(false);
  assert.equal(timer(), undefined);
  device.configure(true);
  const next = attempts[attempts.length - 1];
  await next.finish();
  next.events.onStopped(null, 1006);
  assert.equal(timer()?.delay, 1000);
  device.stop();
});

test("a denied device or unavailable encoder reports the cause without retry", async () => {
  const { device, state, attempts, timer } = fixture();
  device.configure(true);
  await attempts[0].fail(null);
  assert.equal(state.error, "unavailable");
  device.configure(true);
  await attempts[1].finish();
  attempts[1].events.onStopped("refused");
  assert.equal(state.error, "refused");
  assert.equal(state.plugged, false);
  assert.equal(timer(), undefined);
  device.configure(false);
  assert.equal(state.error, null);
});

test("an evicted or invalid capture socket waits for the next attachment", async () => {
  for (const code of [4000, 4001]) {
    let claim = "first";
    const { device, attempts, state, timer } = fixture(() => claim);
    device.configure(true);
    await attempts[0].finish();
    attempts[0].events.onStopped(null, code);
    assert.equal(timer(), undefined);
    assert.equal(state.plugged, false);
    assert.equal(state.error, null);
    claim = "next";
    device.configure(true);
    assert.equal(attempts.length, 2);
    device.stop();
  }
});

test("a late eviction on the previous claim does not disable a reattached device", async () => {
  let claim = "first";
  const { device, attempts, timer } = fixture(() => claim);
  device.configure(true);
  await attempts[0].finish();
  claim = "next";
  device.configure(true);
  assert.equal(attempts.length, 1);
  attempts[0].events.onStopped(null, 4001);
  timer()?.run();
  assert.equal(attempts.length, 2);
  device.stop();
});

test("ending the session cancels an encoder check and ignores a late close", async () => {
  const { device, attempts, timer } = fixture();
  device.configure(true);
  device.configure(false);
  assert.equal(attempts[0].events.signal.aborted, true);
  await attempts[0].finish();
  assert.equal(attempts[0].stopped, true);
  attempts[0].events.onStopped(null, 1006);
  assert.equal(timer(), undefined);
});
