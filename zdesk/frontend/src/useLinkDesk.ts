import { useEffect, useLayoutEffect, useRef } from "react";
import { adaptivePolicy, canAdapt, renderSample } from "./desktopAdaptive.ts";
import {
  bridgeVersion,
  events,
  type Reply,
  sessionPhase,
  type ViewerState,
} from "./desktopContract.ts";
import { isFullscreen, toggleFullscreen } from "./fullscreen.ts";
import { t } from "./i18n/index.ts";
import { keyboardLocked, keyboardLockSettled } from "./keyboardLock.ts";
import {
  type Command,
  clipboardProof,
  configureDesktop,
  desktopCommand,
  desktopConfig,
  desktopViewport,
  isDesktopHost,
  validDraft,
} from "./linkDesk.ts";
import type { ClipboardSnapshot } from "./protocol.ts";
import {
  overClipboardLimit,
  type useRemoteDesktop,
} from "./useRemoteDesktop.ts";
import { virtualResolutionOptions } from "./virtualResolution.ts";

type Session = ReturnType<typeof useRemoteDesktop>;

function connected(s: Session) {
  return s.status === "connected" && s.mode === "desktop" && s.size !== null;
}

function blocked(s: Session) {
  return (
    !connected(s) ||
    s.viewOnly ||
    s.remoteResizing ||
    s.screenUnavailable ||
    !!s.videoError ||
    !!s.oversize
  );
}

function send(
  ...[event, data]:
    | [typeof events.state, ViewerState]
    | [typeof events.result, Reply]
) {
  document.dispatchEvent(
    new CustomEvent(event, { detail: JSON.stringify(data) }),
  );
}

function codec(s: Session) {
  const v = s.videoStream;
  if (v?.standard) {
    return "Apple Adaptive";
  }
  if (v?.tiles) {
    return v.regions ? "Tiles + H.264" : "PNG / JPEG";
  }
  if (v?.composed) {
    return s.hostPicture?.codecs.join(" / ") || "RDP Graphics";
  }
  return v?.decode || s.renderPlan || null;
}

// Apple answers each read with a cached reply before fetching again. The
// first reply alone can equal today's draft while the real pasteboard has
// changed elsewhere. Wait for fresh evidence, never paste on a timer.
function waitForPasteboard(s: Session, text: string, signal: AbortSignal) {
  return new Promise<boolean>((resolve) => {
    const confirmed = clipboardProof(text);
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      s.observePaste.current = null;
      resolve(ok);
    };
    const cancel = () => finish(false);
    const timer = setTimeout(cancel, 4500);
    signal.addEventListener("abort", cancel);
    s.observePaste.current = (
      snapshot: ClipboardSnapshot,
      requested: boolean,
    ) => {
      if (confirmed(snapshot, requested)) {
        finish(true);
      }
    };
    s.sendClipboard(text);
    void s.requestClipboard();
  });
}

function state(s: Session, fps: number | null, mbps: number | null) {
  const profile = desktopConfig();
  if (!profile) {
    return;
  }
  const sizes =
    profile.resolution &&
    virtualResolutionOptions(
      screen.width,
      screen.height,
      Math.round(window.devicePixelRatio * 100) / 100,
    );
  const snapshot = {
    status: s.status,
    mode: s.mode,
    pending: !!s.pendingTarget,
    connected: connected(s),
    blocked: blocked(s),
    full: isFullscreen(),
    keyboardLocked: keyboardLocked(),
    width: s.size?.w ?? null,
    height: s.size?.h ?? null,
    scale: s.size?.scale ?? null,
    fps,
    mbps,
    latencyMs: null,
    codec: codec(s),
    retryAt: s.stats.current.retryAt,
    audio: s.audioEnabled,
    canAudio: s.canAudio && !s.audioBlock,
    audioError: s.audioError,
    error: s.connectError || s.videoError || null,
    quality: profile.quality,
    adaptiveEnabled: s.stats.current.adaptiveEnabled,
    adaptiveReduced: s.stats.current.reduced,
    viewportPercent: s.stats.current.reduced ? 80 : 100,
    queueMs: s.stats.current.queueMs,
    drawMs: s.stats.current.drawMs,
    clipboard: profile.clipboard,
    keyMode: profile.keyMode,
    resolution:
      profile.resolution && sizes
        ? {
            selection: profile.resolution,
            recommended: sizes.recommended.id,
            options: sizes.options.map((size) => size.id),
          }
        : undefined,
  };
  send(events.state, { ...snapshot, phase: sessionPhase(snapshot) });
}

function ensure(
  condition: unknown,
  reason = t("desktop.unavailable"),
): asserts condition {
  if (!condition) {
    throw Error(reason);
  }
}

function retry(s: Session) {
  if (s.status === "connected" && s.mode === "picker" && !s.pendingTarget) {
    // No listener while targets are loading, so wait until Start can be sent.
    const ev = new Event("linkdesk:retryTarget", { cancelable: true });
    ensure(!document.dispatchEvent(ev));
    return;
  }
  ensure(["reconnecting", "failed", "unavailable", "idle"].includes(s.status));
  s.retry();
}

function clipboardEnabled() {
  return desktopConfig()?.clipboard !== "off";
}

function disconnect(s: Session, secondary: boolean) {
  if (secondary) {
    s.releaseTab();
  } else if (s.mode === "desktop") {
    s.switchTarget();
  }
}

function adaptiveMonitor() {
  const decide = adaptivePolicy();
  return (s: Session, elapsed: number) => {
    const stats = s.stats.current;
    const { w, h } = desktopViewport(
      document.documentElement.clientWidth,
      document.documentElement.clientHeight,
    );
    const enabled =
      connected(s) &&
      desktopConfig()?.quality === "auto" &&
      canAdapt(s.dynamicScreen(), s.displays.length, w, h);
    const sample = renderSample(
      stats.frames,
      stats.slow,
      stats.queued,
      stats.draw,
    );
    stats.adaptiveEnabled = enabled;
    stats.queueMs = sample.queueMs;
    stats.drawMs = sample.drawMs;
    stats.queued = 0;
    stats.slow = 0;
    stats.draw = 0;
    const next = decide(
      enabled,
      elapsed,
      blocked(s) || document.hidden ? null : sample,
    );
    if (next !== stats.reduced) {
      stats.reduced = next;
      if (connected(s) && s.dynamicScreen()) {
        document.dispatchEvent(new Event("linkdesk:resize"));
      }
    }
  };
}

function meter() {
  const monitor = adaptiveMonitor();
  let sampleAt = performance.now();
  let fps: number | null = null;
  let mbps: number | null = null;
  return (s: Session) => {
    const { frames, bytes } = s.stats.current;
    const now = performance.now();
    const elapsed = now - sampleAt;
    const live = connected(s);
    if (!live || elapsed >= 900) {
      monitor(s, elapsed);
      fps = live ? Math.round((frames * 1000) / elapsed) : null;
      mbps = live ? Number(((bytes * 8) / elapsed / 1000).toFixed(2)) : null;
      sampleAt = now;
      s.stats.current.frames = 0;
      s.stats.current.bytes = 0;
    }
    state(s, fps, mbps);
  };
}

async function copyText(s: Session) {
  const result = await s.requestClipboard();
  ensure(
    result &&
      !result.unconfirmed &&
      result.oversizedBytes === null &&
      clipboardEnabled(),
    t("desktop.unverified"),
  );
  return { text: result.text };
}

function commands(
  get: () => Session,
  focus: () => void,
  secondary: boolean,
  report: () => void,
) {
  let paste: AbortController | null = null;
  const cancel = () => paste?.abort();
  async function textCommand(
    s: Session,
    cmd: Extract<Command, { action: "copyText" | "paste" | "sendText" }>,
  ) {
    ensure(clipboardEnabled(), t("desktop.clipboardOff"));
    ensure(!secondary && !paste);
    if (cmd.action === "copyText") {
      return copyText(s);
    }
    const text = cmd.text;
    ensure(
      typeof text === "string" && !overClipboardLimit(text),
      t("desktop.textLimit"),
    );
    if (cmd.action === "sendText") {
      s.sendClipboard(text);
      return;
    }
    ensure(validDraft(cmd));
    const socket = s.activeSocket();
    paste = new AbortController();
    try {
      const valid = await waitForPasteboard(s, text, paste.signal);
      ensure(
        valid &&
          !paste.signal.aborted &&
          !blocked(get()) &&
          document.hasFocus() &&
          socket === get().activeSocket() &&
          socket?.readyState === WebSocket.OPEN &&
          clipboardEnabled(),
        t("desktop.unverified"),
      );
      s.sendKeyCombo([s.remoteIsMac ? "MetaLeft" : "ControlLeft", "KeyV"]);
    } finally {
      paste = null;
    }
  }
  async function sessionCommand(s: Session, cmd: Command) {
    switch (cmd.action) {
      case "retry":
        return retry(s);
      case "disconnect":
        return disconnect(s, secondary);
      case "menu":
        ensure(connected(s));
        document.dispatchEvent(new Event("linkdesk:menu"));
        return;
      case "fullscreen":
        ensure(connected(s) || isFullscreen());
        document.dispatchEvent(new Event("linkdesk:closeMenu"));
        await toggleFullscreen();
        if (!blocked(get())) {
          focus();
        }
        return;
      case "audio":
        ensure(s.canAudio && !s.audioBlock && typeof cmd.enabled === "boolean");
        s.setAudio(cmd.enabled);
        return;
      case "resolution":
        ensure(!secondary && desktopConfig()?.resolution && !blocked(s));
        ensure(s.activeSocket()?.readyState === WebSocket.OPEN);
        configureDesktop({ resolution: cmd.value });
        report();
        return;
    }
    ensure(!blocked(s) && s.activeSocket()?.readyState === WebSocket.OPEN);
    if (cmd.action === "focus") {
      return focus();
    }
    if (cmd.action === "combo") {
      return s.sendKeyCombo(cmd.codes, cmd.caps);
    }
    ensure(
      cmd.action === "paste" ||
        cmd.action === "sendText" ||
        cmd.action === "copyText",
    );
    return textCommand(s, cmd);
  }
  async function execute(cmd: Command) {
    const s = get();
    const configured = desktopConfig();
    ensure(configured || cmd.action === "configure");
    switch (cmd.action) {
      case "configure":
        configureDesktop(cmd);
        break;
      case "viewport":
        return configureDesktop({ top: cmd.top, bottom: cmd.bottom });
      case "keyMode":
        return configureDesktop({ keyMode: cmd.mode });
      case "clipboard":
        configureDesktop({ clipboard: cmd.mode });
        break;
      case "release":
        s.releaseKeys();
        return;
      default:
        return sessionCommand(s, cmd);
    }
    if (!clipboardEnabled()) {
      s.clearClipboard();
    }
    report();
  }
  return { execute, cancel };
}

// One desktop window has one mounted RemoteDesktop. Keep listeners stable
// across renders and always consult the latest committed state, including
// after async clipboard and full-screen calls.
export function useLinkDesk(
  session: Session,
  focus: () => void,
  secondary: boolean,
) {
  const current = useRef(session);
  const reportRef = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    current.current = session;
    reportRef.current?.();
  });

  useEffect(() => {
    if (!isDesktopHost()) {
      return;
    }
    const update = meter();
    const report = () => {
      const profile = desktopConfig();
      if (!profile) {
        return;
      }
      const s = current.current;
      if (blocked(s) || profile.clipboard === "off") {
        cancel();
      }
      update(s);
    };
    const { execute, cancel } = commands(
      () => current.current,
      focus,
      secondary,
      report,
    );
    const command = (event: Event) => {
      const cmd = desktopCommand((event as CustomEvent<unknown>).detail);
      if (!cmd) {
        return;
      }
      const { id } = cmd;
      void execute(cmd).then(
        (data) => send(events.result, { id, ok: true, ...data }),
        (error) =>
          send(events.result, {
            id,
            ok: false,
            error:
              error instanceof Error ? error.message : t("desktop.unavailable"),
          }),
      );
    };
    const fullscreenChange = () => {
      report();
      void keyboardLockSettled().then(report);
    };
    reportRef.current = report;
    const timer = setInterval(report, 1000);
    document.addEventListener(events.command, command);
    document.addEventListener("fullscreenchange", fullscreenChange);
    window.addEventListener("blur", cancel);
    document.documentElement.dataset.linkdeskProtocol = bridgeVersion;
    document.documentElement.dataset.linkdeskReady = "1";
    document.dispatchEvent(new Event(events.ready));
    return () => {
      cancel();
      clearInterval(timer);
      reportRef.current = null;
      delete document.documentElement.dataset.linkdeskProtocol;
      delete document.documentElement.dataset.linkdeskReady;
      document.removeEventListener(events.command, command);
      document.removeEventListener("fullscreenchange", fullscreenChange);
      window.removeEventListener("blur", cancel);
    };
  }, [focus, secondary]);
}
