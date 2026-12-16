import { useSyncExternalStore } from "react";
import { canAdapt } from "./desktopAdaptive.ts";
import { type Command, type DesktopConfig, events } from "./desktopContract.ts";
import type { ClipboardSnapshot } from "./protocol.ts";
import type { Choices, TargetInfo } from "./targetChoices.ts";
import { isVirtualResolution } from "./virtualResolution.ts";

// The Electron preload and the page have separate JS worlds. Share only
// serialized data and session commands via the document. No Node or IPC
// access is exposed to this page. Ordinary browser tabs never opt in.
export type { Command, DesktopConfig } from "./desktopContract.ts";

type ConfigInput = { [K in keyof DesktopConfig]?: unknown };
const listeners = new Set<() => void>();
let config: DesktopConfig | null = null;
let autoStarted = false;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function desktopConfig() {
  return config;
}
export function useDesktopConfig() {
  return useSyncExternalStore(subscribe, desktopConfig, desktopConfig);
}
export function autoClipboard() {
  // A secondary display can attach before the preload has received the
  // preferences. Never read a clipboard during that interval.
  return config ? config.clipboard === "auto" : !isDesktopHost();
}
export function isDesktopHost() {
  return (
    typeof navigator !== "undefined" && /Electron\//i.test(navigator.userAgent)
  );
}
function keyMode(value: unknown, previous: DesktopConfig | null) {
  return value === "native" ||
    value === "office" ||
    value === "developer" ||
    value === "custom"
    ? value
    : (previous?.keyMode ?? "office");
}

function inset(value: unknown, fallback: number) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(2048, Math.max(0, Math.round(value)))
    : fallback;
}

export function desktopPreferences(
  input: ConfigInput,
  previous: DesktopConfig | null,
) {
  const { clipboard, quality, audio, autoStart, top, bottom } = input;
  const resolution = isVirtualResolution(input.resolution)
    ? input.resolution
    : previous?.resolution;
  return {
    keyMode: keyMode(input.keyMode, previous),
    clipboard:
      clipboard === "off" || clipboard === "auto" || clipboard === "manual"
        ? clipboard
        : (previous?.clipboard ?? "manual"),
    quality:
      quality === "sharp" ||
      quality === "save" ||
      quality === "smooth" ||
      quality === "auto"
        ? quality
        : (previous?.quality ?? "auto"),
    audio: typeof audio === "boolean" ? audio : (previous?.audio ?? false),
    autoStart:
      typeof autoStart === "boolean"
        ? autoStart
        : (previous?.autoStart ?? false),
    top: inset(top, previous?.top ?? 0),
    bottom: inset(bottom, previous?.bottom ?? 0),
    ...(resolution === undefined ? {} : { resolution }),
  } satisfies DesktopConfig;
}

export function configureDesktop(input: ConfigInput) {
  const next = desktopPreferences(input, config);
  const resize =
    !config ||
    config.top !== next.top ||
    config.bottom !== next.bottom ||
    config.quality !== next.quality ||
    config.resolution !== next.resolution;
  if (
    config &&
    (Object.keys(next) as (keyof DesktopConfig)[]).every(
      (key) => config?.[key] === next[key],
    )
  ) {
    return;
  }
  config = next;
  for (const listener of listeners) {
    listener();
  }
  if (resize) {
    document.dispatchEvent(new Event("linkdesk:resize"));
  }
}

// Auto-start is consumed exactly once per page. An error or a user-initiated
// disconnect must leave the picker available.
export function consumeAutoStart() {
  if (!config?.autoStart || autoStarted) {
    return false;
  }
  autoStarted = true;
  return true;
}

// Use the picker's existing capability checks. Policy only seeds the first
// choice; a manual selection made in the picker always wins.
export function desktopChoices(
  target: TargetInfo,
  profile: DesktopConfig | null,
): Partial<Choices> {
  if (!profile) {
    return {};
  }
  const { audio, quality } = profile;
  const prefs: Partial<Choices> = { audio: audio ? "opus" : "off" };
  if (quality === "auto") {
    return prefs;
  }
  prefs.pipeline =
    quality === "sharp"
      ? "high-quality"
      : quality === "smooth"
        ? "adaptive-region"
        : "adaptive-desktop";
  if (target.passthroughs.includes("apple-media")) {
    prefs.passthrough = quality === "smooth" ? "apple-h264" : "apple-media";
  } else if (target.passthroughs.includes("apple-adaptive")) {
    prefs.passthrough = quality === "sharp" ? null : "apple-adaptive";
  } else if (target.passthroughs.includes("wlshare-video")) {
    prefs.passthrough = quality === "sharp" ? "wlshare-444" : "wlshare-video";
  }
  return prefs;
}

// Report only usable CSS points, keeping the wire's density unchanged. Only a
// session that already opted into dynamic resizing receives these dimensions.
export function desktopViewport(
  width: number,
  height: number,
  profile = config,
  reduced = false,
) {
  const available = Math.max(
    1,
    height - (profile?.top ?? 0) - (profile?.bottom ?? 0),
  );
  const ratio =
    profile?.quality === "save" && width > 1280
      ? 1280 / width
      : profile?.quality === "auto" &&
          reduced &&
          canAdapt(true, 1, width, available)
        ? 0.8
        : 1;
  return {
    w: Math.round(width * ratio),
    h: Math.max(1, Math.round(available * ratio)),
  };
}

// A command is emitted by the preload with a monotonically increasing
// positive request number. Reject malformed commands before any input or
// clipboard side effect. Text transfers and paste are distinct operations.
export function desktopCommand(detail: unknown): Command | null {
  if (typeof detail !== "string" || detail.length > 3_200_000) {
    return null;
  }
  let cmd: Record<string, unknown>;
  try {
    cmd = JSON.parse(detail);
  } catch {
    return null;
  }
  if (
    !cmd ||
    typeof cmd.action !== "string" ||
    typeof cmd.id !== "number" ||
    !Number.isSafeInteger(cmd.id) ||
    cmd.id < 1
  ) {
    return null;
  }
  return parseCommand(cmd, cmd.id);
}

function validCodes(codes: unknown): codes is string[] {
  return (
    Array.isArray(codes) &&
    codes.length > 0 &&
    codes.length <= 12 &&
    codes.every(
      (code) =>
        typeof code === "string" && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(code),
    )
  );
}

function configurationCommand(
  raw: Record<string, unknown>,
  id: number,
): Command | null {
  const { action, mode, top, bottom } = raw;
  switch (action) {
    case "configure": {
      const config = desktopPreferences(raw, null);
      if (
        (raw.resolution !== undefined &&
          !isVirtualResolution(raw.resolution)) ||
        !Object.entries(config).every(([key, value]) => raw[key] === value)
      ) {
        return null;
      }
      return { action, id, ...config };
    }
    case "viewport":
      return typeof top === "number" && typeof bottom === "number"
        ? { action, id, top, bottom }
        : null;
    case "clipboard":
      return mode === "auto" || mode === "off" || mode === "manual"
        ? { action, id, mode }
        : null;
    case "keyMode": {
      const parsed = keyMode(mode, null);
      return parsed === mode ? { action, id, mode: parsed } : null;
    }
    default:
      return null;
  }
}

function parseCommand(
  raw: Record<string, unknown>,
  id: number,
): Command | null {
  const { action, codes, caps, enabled, text } = raw;
  switch (action) {
    case "combo":
      return validCodes(codes) &&
        (caps === undefined || typeof caps === "boolean")
        ? { action, id, codes, caps }
        : null;
    case "audio":
      return typeof enabled === "boolean" ? { action, id, enabled } : null;
    case "resolution":
      return isVirtualResolution(raw.value)
        ? { action, id, value: raw.value }
        : null;
    case "paste":
    case "sendText":
      return typeof text === "string" ? { action, id, text } : null;
    case "copyText":
    case "retry":
    case "disconnect":
    case "menu":
    case "fullscreen":
    case "focus":
    case "release":
      return { action, id };
    default:
      return configurationCommand(raw, id);
  }
}
export function validDraft(cmd: { action: unknown; text?: unknown }) {
  return (
    cmd.action === "paste" &&
    typeof cmd.text === "string" &&
    cmd.text !== "" &&
    !cmd.text.includes("\0")
  );
}

export function matchesClipboard(
  expected: string,
  value: ClipboardSnapshot | null,
) {
  // A baseline VNC server may have no clipboard at all. Never trigger a paste
  // on an unconfirmed response, a timeout, or text from a previous request.
  return (
    value !== null &&
    !value.unconfirmed &&
    value.oversizedBytes === null &&
    expected.replaceAll("\r\n", "\n") === value.text.replaceAll("\r\n", "\n")
  );
}

// The first requested response can be cached even for Apple pasteboards.
// An unsolicited matching push, or the subsequent fresh answer, can confirm.
export function clipboardProof(expected: string) {
  let sawCache = false;
  return (value: ClipboardSnapshot, requested: boolean) => {
    if (requested && !sawCache) {
      sawCache = true;
      return false;
    }
    return matchesClipboard(expected, value);
  };
}

export function displayInDesktop(tab: number) {
  if (!config || tab !== 2) {
    return false;
  }
  document.dispatchEvent(
    new CustomEvent(events.display, { detail: String(tab) }),
  );
  return true;
}
