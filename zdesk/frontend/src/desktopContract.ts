import type { VirtualResolution } from "./virtualResolution.ts";

// Shared by the engine and Electron. Keep this module dependency-free.
export type DesktopConfig = {
  clipboard: "auto" | "manual" | "off";
  quality: "auto" | "sharp" | "smooth" | "save";
  keyMode: "native" | "office" | "developer" | "custom";
  audio: boolean;
  autoStart: boolean;
  top: number;
  bottom: number;
  resolution?: VirtualResolution;
};

export type Payloads = {
  configure: DesktopConfig;
  viewport: Pick<DesktopConfig, "top" | "bottom">;
  clipboard: { mode: DesktopConfig["clipboard"] };
  keyMode: { mode: DesktopConfig["keyMode"] };
  combo: { codes: string[]; caps?: boolean };
  audio: { enabled: boolean };
  resolution: { value: VirtualResolution };
  paste: { text: string };
  sendText: { text: string };
  copyText: undefined;
  retry: undefined;
  disconnect: undefined;
  menu: undefined;
  fullscreen: undefined;
  focus: undefined;
  release: undefined;
};
export type Command = {
  [K in keyof Payloads]: {
    id: number;
    action: K;
  } & (Payloads[K] extends undefined ? unknown : Payloads[K]);
}[keyof Payloads];
export type Reply =
  | { id: number; ok: true; text?: string }
  | { id: number; ok: false; error: string };
export const bridgeVersion = "linkdesk.viewer.v3";
export const events = {
  state: "linkdesk:state",
  result: "linkdesk:result",
  ready: "linkdesk:ready",
  command: "linkdesk:command",
  display: "linkdesk:display",
} as const;
export const phases = [
  "connecting",
  "connected",
  "waiting",
  "reconnecting",
  "failed",
  "disconnected",
] as const;
export type Phase = (typeof phases)[number];
export type ViewerState = Pick<
  DesktopConfig,
  "audio" | "quality" | "clipboard" | "keyMode"
> & {
  phase: Phase;
  status: string;
  mode: string;
  pending: boolean;
  connected: boolean;
  blocked: boolean;
  full: boolean;
  keyboardLocked: boolean;
  width: number | null;
  height: number | null;
  scale: number | null;
  fps: number | null;
  mbps: number | null;
  latencyMs: number | null;
  codec: string | null;
  retryAt: number | null;
  canAudio: boolean;
  audioError: string | null;
  error: string | null;
  adaptiveEnabled: boolean;
  adaptiveReduced: boolean;
  viewportPercent: number;
  queueMs: number | null;
  drawMs: number | null;
  resolution?: {
    selection: VirtualResolution;
    recommended: VirtualResolution;
    options: VirtualResolution[];
  };
};
export function sessionPhase(
  s: Pick<ViewerState, "connected" | "error" | "pending" | "status" | "mode">,
): Phase {
  // A retry can carry both the last failure's reason and a pending target.
  // Only the transport knows whether it is still trying.
  if (s.status === "connecting" || s.status === "reconnecting") {
    return s.status;
  }
  if (s.status !== "connected") {
    return "failed";
  }
  if (s.connected) {
    return "connected";
  }
  // The control socket can reopen before the display reports its size.
  // Reserve "waiting" for an idle picker, which ends the previous desktop.
  if (s.pending || s.mode === "desktop") {
    return "connecting";
  }
  return s.error ? "failed" : "waiting";
}
