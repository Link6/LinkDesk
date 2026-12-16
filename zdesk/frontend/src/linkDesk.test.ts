import assert from "node:assert/strict";
import { test } from "node:test";
import { adaptivePolicy, canAdapt, renderSample } from "./desktopAdaptive.ts";
import { sessionPhase } from "./desktopContract.ts";
import {
  clipboardProof,
  desktopChoices,
  desktopCommand,
  desktopPreferences,
  desktopViewport,
  matchesClipboard,
  validDraft,
} from "./linkDesk.ts";
import type { ClipboardSnapshot } from "./protocol.ts";
import type { TargetInfo } from "./targetChoices.ts";
import {
  virtualResolutionOptions,
  virtualResolutionSize,
} from "./virtualResolution.ts";

test("virtual display presets fit the local screen and the Mac's backing size", () => {
  assert.equal(
    virtualResolutionOptions(1366, 768, 1).recommended.id,
    "1280x720",
  );
  assert.equal(
    virtualResolutionOptions(1512, 982, 2).recommended.id,
    "1440x900",
  );
  assert.equal(
    virtualResolutionSize("2560x1440", 1920, 1080, 2).id,
    "1920x1080",
  );
  assert.equal(
    virtualResolutionSize("2560x1440", 1920, 1080, 1).id,
    "2560x1440",
  );
  assert.deepEqual(
    desktopCommand('{"id":1,"action":"resolution","value":"1920x1080"}'),
    {
      id: 1,
      action: "resolution",
      value: "1920x1080",
    },
  );
  assert.equal(
    desktopCommand('{"id":1,"action":"resolution","value":"4096x2160"}'),
    null,
  );
});

const mac: TargetInfo = {
  name: "Mac",
  protocol: "vnc",
  subtype: "ard-high-performance",
  host: "192.0.2.2",
  port: 5900,
  resize: true,
  size: null,
  defaultSize: { w: 1440, h: 900 },
  audio: false,
  software: false,
  passthroughs: ["apple-media", "apple-h264"],
  placement: true,
  pipeline: false,
  standardView: false,
  camera: false,
  microphone: false,
};

test("ordinary web sessions keep the existing viewport and picker", () => {
  assert.deepEqual(desktopViewport(1560, 902, null), { w: 1560, h: 902 });
  assert.deepEqual(desktopChoices(mac, null), {});
});

test("a toolbar resize preserves native keys and the clipboard policy", () => {
  const first = desktopPreferences(
    {
      keyMode: "native",
      clipboard: "off",
      autoStart: true,
      top: 48,
    },
    null,
  );
  const next = desktopPreferences(
    { top: 0, bottom: -2, clipboard: "invalid" },
    first,
  );
  assert.deepEqual(next, { ...first, top: 0 });
  assert.deepEqual(desktopViewport(1280, 820, first), { w: 1280, h: 772 });
  assert.deepEqual(desktopViewport(1280, 820, next), { w: 1280, h: 820 });
});

test("data saving preserves aspect ratio and never upscales small windows", () => {
  const profile = desktopPreferences({ quality: "save", top: 48 }, null);
  assert.deepEqual(desktopViewport(1920, 1128, profile), { w: 1280, h: 720 });
  assert.deepEqual(desktopViewport(800, 548, profile), { w: 800, h: 500 });
  assert.equal(desktopViewport(800, 20, profile).h, 1);
});

test("desktop policies seed only the picker options and leave camera and mic alone", () => {
  const video = desktopPreferences({ quality: "smooth", audio: true }, null);
  const sharp = desktopPreferences({ quality: "sharp", audio: false }, null);
  assert.deepEqual(desktopChoices(mac, video), {
    pipeline: "adaptive-region",
    audio: "opus",
    passthrough: "apple-h264",
  });
  assert.deepEqual(desktopChoices(mac, sharp), {
    pipeline: "high-quality",
    audio: "off",
    passthrough: "apple-media",
  });
  const standard: TargetInfo = {
    ...mac,
    subtype: "ard",
    passthroughs: ["apple-adaptive"],
  };
  assert.equal(desktopChoices(standard, sharp).passthrough, null);
  assert.equal(desktopChoices(standard, video).passthrough, "apple-adaptive");
});

const sample: ClipboardSnapshot = {
  text: "第一行\r\n第二行 🍎",
  changedAtMs: 12345,
  oversizedBytes: null,
  unconfirmed: false,
};
test("a cached response cannot authorize pasting a draft", () => {
  const accept = clipboardProof("第一行\n第二行 🍎");
  assert.equal(accept(sample, true), false);
  assert.equal(accept({ ...sample, text: "old" }, true), false);
  assert.equal(accept(sample, true), true);
});
test("only a full matching clipboard update confirms a paste", () => {
  const accept = clipboardProof(sample.text);
  assert.equal(matchesClipboard(sample.text, null), false);
  assert.equal(accept({ ...sample, unconfirmed: true }, false), false);
  assert.equal(accept({ ...sample, oversizedBytes: 600000 }, false), false);
  assert.equal(accept({ ...sample, text: `${sample.text}  ` }, false), false);
  assert.equal(accept(sample, false), true);
});

test("only explicit valid drafts can reach the paste operation", () => {
  for (const detail of [
    "",
    "{}",
    "null",
    "bad json",
    '{"action":"paste","text":"old"}',
    '{"action":"paste","id":0,"text":"draft"}',
  ]) {
    assert.equal(desktopCommand(detail), null);
  }
  for (const action of ["pasteNow", "sendText", "copyText", "focus", ""]) {
    assert.equal(validDraft({ action, text: "draft" }), false);
  }
  for (const text of [null, {}, [], 9, "", "a\0b"]) {
    assert.equal(validDraft({ action: "paste", text }), false);
  }
  const command = desktopCommand(
    JSON.stringify({ id: 1, action: "paste", text: "草稿" }),
  );
  assert.ok(command && validDraft(command));
});

test("only a large single dynamic display is eligible for auto downscaling", () => {
  assert.equal(canAdapt(true, 0, 1920, 1080), true);
  assert.equal(canAdapt(true, 1, 1200, 1920), true);
  assert.equal(canAdapt(true, 2, 1920, 1080), false);
  assert.equal(canAdapt(false, 1, 1920, 1080), false);
  assert.equal(canAdapt(true, 1, 960, 540), false);
  const auto = desktopPreferences({ quality: "auto", top: 48 }, null);
  assert.deepEqual(desktopViewport(1920, 1128, auto, true), {
    w: 1536,
    h: 864,
  });
  assert.deepEqual(
    desktopViewport(1920, 1128, { ...auto, quality: "sharp" }, true),
    { w: 1920, h: 1080 },
  );
});

const overloaded = renderSample(20, 12, 1800, 500);
const recovered = renderSample(30, 0, 90, 240);
const idle = renderSample(0, 0, 0, 0);
test("idle and occasional long paints never lower resolution", () => {
  const sample = adaptivePolicy();
  assert.equal(idle.queueMs, null);
  assert.equal(overloaded.queueMs, 90);
  assert.equal(overloaded.drawMs, 25);
  for (let i = 0; i < 10; i++) {
    assert.equal(sample(true, 1000, overloaded), false);
    assert.equal(sample(true, 1000, idle), false);
    assert.equal(sample(true, 1000, renderSample(30, 1, 1200, 140)), false);
    assert.equal(sample(true, 4000, overloaded), false);
    assert.equal(sample(true, 1000, null), false);
  }
});
test("sustained congestion scales down, then sustained recovery scales back after a hold", () => {
  const sample = adaptivePolicy();
  for (let i = 0; i < 3; i++) {
    assert.equal(sample(true, 1000, overloaded), false);
  }
  assert.equal(sample(true, 1000, overloaded), true);
  for (let i = 0; i < 19; i++) {
    assert.equal(sample(true, 1000, recovered), true);
  }
  assert.equal(sample(true, 1000, recovered), false);
  for (let i = 0; i < 9; i++) {
    assert.equal(sample(true, 1000, overloaded), false);
  }
  assert.equal(sample(true, 1000, overloaded), true);
  for (let i = 0; i < 20; i++) {
    assert.equal(sample(true, 1000, idle), true);
  }
  assert.equal(sample(false, 1000, overloaded), false);
});

test("the engine reports a phase independently of DOM focus and layout", () => {
  const input = {
    status: "connected",
    mode: "picker",
    connected: false,
    error: null,
    pending: false,
  };
  assert.equal(sessionPhase(input), "waiting");
  assert.equal(sessionPhase({ ...input, pending: true }), "connecting");
  assert.equal(
    sessionPhase({ ...input, mode: "desktop", connected: true }),
    "connected",
  );
  assert.equal(sessionPhase({ ...input, error: "failed" }), "failed");
  assert.equal(
    sessionPhase({ ...input, status: "reconnecting" }),
    "reconnecting",
  );
});

test("reattaching with a retry reason never reports a failed or ended desktop", () => {
  const live = {
    mode: "desktop",
    status: "connected",
    connected: true,
    pending: false,
    error: null,
  };
  const retry = {
    ...live,
    status: "reconnecting",
    connected: false,
    error: "temporarily unavailable",
  };
  const socketOpen = { ...retry, status: "connected" };
  assert.deepEqual(
    [live, retry, socketOpen, { ...socketOpen, error: null }, live].map(
      sessionPhase,
    ),
    ["connected", "reconnecting", "connecting", "connecting", "connected"],
  );
});

test("a pending target cannot hide a stopped retry or override a live retry", () => {
  const attempt = {
    mode: "picker",
    status: "reconnecting",
    connected: false,
    pending: true,
    error: "temporary",
  };
  assert.equal(sessionPhase(attempt), "reconnecting");
  assert.equal(sessionPhase({ ...attempt, status: "connected" }), "connecting");
  assert.equal(sessionPhase({ ...attempt, status: "failed" }), "failed");
  assert.equal(
    sessionPhase({ ...attempt, status: "takenOver", error: null }),
    "failed",
  );
});

test("the host command envelope discriminates payloads", () => {
  const parse = (data: unknown) => desktopCommand(JSON.stringify(data));
  for (const payload of [
    { action: "unknown" },
    { action: "combo", codes: [1] },
    { action: "configure" },
    { action: "audio", enabled: 1 },
    { action: "clipboard", mode: "broken" },
  ]) {
    assert.equal(parse({ id: 1, ...payload }), null);
  }
  const audio = { id: 1, action: "audio", enabled: true };
  assert.deepEqual(parse(audio), audio);
});
