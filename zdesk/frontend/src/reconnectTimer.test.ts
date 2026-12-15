import assert from "node:assert/strict";
import { test } from "node:test";
import { createReconnect } from "./reconnectTimer.ts";

function fixture() {
  const reports: string[] = [];
  const deadlines: (number | null)[] = [];
  let pending: { delay: number; run(): void } | undefined;
  let attempts = 0;
  const controller = createReconnect(
    {
      connect() {
        attempts++;
      },
      deadline(at) {
        deadlines.push(at);
      },
      report(reason) {
        reports.push(reason);
      },
    },
    (delay, run) => {
      assert.equal(pending, undefined);
      pending = { delay, run };
      return () => {
        pending = undefined;
      };
    },
  );
  const tick = () => {
    const timer = pending;
    assert.ok(timer);
    pending = undefined;
    timer.run();
    return timer.delay;
  };
  return {
    controller,
    tick,
    reports,
    deadlines,
    pending: () => pending,
    attempts: () => attempts,
  };
}

test("a lost connection has one retry and a capped delay up to the first control message", () => {
  const { controller, tick, reports, deadlines, attempts } = fixture();
  for (const delay of [1000, 2000, 4000, 8000, 15000, 15000]) {
    controller.retry("offline");
    controller.retry("duplicate");
    assert.equal(typeof deadlines.at(-1), "number");
    assert.equal(tick(), delay);
    assert.equal(deadlines.at(-1), null);
  }
  assert.deepEqual(reports, ["offline", "offline"]);
  assert.equal(attempts(), 6);
  controller.attached();
  controller.retry("dropped again");
  assert.equal(tick(), 1000);
  assert.equal(reports.length, 2);
});

test("a manual start, tab release or unmount cancels the timer and clears its deadline", () => {
  const { controller, tick, deadlines, pending, attempts } = fixture();
  controller.retry();
  tick();
  controller.retry();
  controller.reset();
  assert.equal(pending(), undefined);
  assert.equal(deadlines.at(-1), null);
  assert.equal(attempts(), 1);
  controller.retry();
  assert.equal(tick(), 1000);
});
