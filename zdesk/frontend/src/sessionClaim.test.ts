import assert from "node:assert/strict";
import { test } from "node:test";
import { VERSION_HEADER } from "./gatewayVersion.ts";
import {
  createSessionClaim,
  logoutSession,
  SESSION_KEY,
} from "./sessionClaim.ts";

function answer(status: number, body = "{}", version = "1") {
  return new Response(body, { status, headers: { [VERSION_HEADER]: version } });
}

function fixture(
  request: (init: RequestInit) => Promise<Response>,
  blocked = false,
) {
  const saved = new Map<string, string>();
  const claim = createSessionClaim({
    storage: () => {
      if (blocked) {
        throw new Error("storage disabled");
      }
      return {
        getItem: (key) => saved.get(key) ?? null,
        setItem: (key, value) => saved.set(key, value),
      };
    },
    request: (path, init) => {
      assert.equal(path, "/api/session");
      assert.equal(init?.method, "POST");
      assert.ok(init);
      return request(init);
    },
    page: "1",
  });
  return { claim, saved };
}

test("a claim reuses this tab's slot and carries the current cancellation signal", async () => {
  const { signal } = new AbortController();
  const { claim, saved } = fixture(async (init) => {
    assert.equal(init.signal, signal);
    assert.deepEqual(JSON.parse(String(init.body)), {
      force: true,
      sessionId: "previous",
    });
    return answer(200, '{"sessionId":"current"}');
  });
  saved.set(SESSION_KEY, "previous");
  assert.deepEqual(await claim(true, signal), {
    kind: "claimed",
    sessionId: "current",
  });
  assert.equal(saved.get(SESSION_KEY), "current");
});

test("a superseded answer cannot replace the current session even if fetch ignored abort", async () => {
  let resolve!: (res: Response) => void;
  const late = new Promise<Response>((done) => {
    resolve = done;
  });
  const { claim, saved } = fixture(async (init) =>
    JSON.parse(String(init.body)).force
      ? answer(200, '{"sessionId":"new"}')
      : late,
  );
  const first = new AbortController();
  const old = claim(false, first.signal);
  first.abort();
  await claim(true, new AbortController().signal);
  resolve(answer(200, '{"sessionId":"old"}'));
  assert.equal((await old).kind, "cancelled");
  assert.equal(saved.get(SESSION_KEY), "new");
});

test("stale pages, refusals and malformed replies never replace an existing claim", async () => {
  for (const [response, kind] of [
    [answer(409), "busy"],
    [answer(401), "unauthorized"],
    [answer(409, "{}", "2"), "stale"],
    [answer(401, "{}", "2"), "stale"],
    [answer(502), "failed"],
    [answer(200, "bad json"), "failed"],
    [answer(200), "failed"],
    [answer(200, '{"sessionId":false}'), "failed"],
    [answer(200, '{"sessionId":""}'), "failed"],
    [answer(200, "null"), "failed"],
  ] as const) {
    const { claim, saved } = fixture(async () => response);
    saved.set(SESSION_KEY, "keep");
    assert.equal((await claim(false, new AbortController().signal)).kind, kind);
    assert.equal(saved.get(SESSION_KEY), "keep");
  }
});

test("only a missing reply is a transient failure", async () => {
  const { claim } = fixture(async () => {
    throw new Error("offline");
  });
  assert.deepEqual(await claim(false, new AbortController().signal), {
    kind: "retry",
    reason: "offline",
  });
});

test("with storage disabled the same live page can still reclaim its own slot", async () => {
  const requests: unknown[] = [];
  const { claim } = fixture(async (init) => {
    requests.push(JSON.parse(String(init.body)));
    return answer(200, '{"sessionId":"mine"}');
  }, true);
  const { signal } = new AbortController();
  await claim(false, signal);
  await claim(false, signal);
  assert.deepEqual(requests, [
    { force: false },
    { force: false, sessionId: "mine" },
  ]);
});

test("logout reaches the gateway with blocked storage and rechecks even after a lost reply", async () => {
  for (const blocked of [true, false]) {
    const steps: string[] = [];
    await logoutSession(
      () => steps.push("check"),
      async (path, init) => {
        steps.push(`${init?.method} ${path}`);
        if (!blocked) {
          throw new Error("lost reply");
        }
        return answer(200);
      },
      () => {
        if (blocked) {
          throw new Error("storage disabled");
        }
        return { removeItem: (key) => steps.push(key) };
      },
    );
    assert.deepEqual(steps, [
      ...(blocked ? [] : [SESSION_KEY]),
      "POST /api/auth/logout",
      "check",
    ]);
  }
});
