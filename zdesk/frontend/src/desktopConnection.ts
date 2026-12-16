import { tabId } from "./displayTab.ts";
import { gatewayDisplaySocketUrl } from "./gateway.ts";
import { t } from "./i18n/index.ts";
import { createReconnect } from "./reconnectTimer.ts";
import { type ClaimResult, createSessionClaim } from "./sessionClaim.ts";
import type { after } from "./timer.ts";

// The WebSocket/claim connection-flow state machine (independent of the
// picker-vs-desktop `mode` the attached socket carries):
//
//   connecting ──► connected ──(drop)──► reconnecting ──► connected …
//        │              │                     │
//     (409) busy     (4001) takenOver      (409) busy
//        │              │
//     takeOver()     takeOver()
//
// Reconnects are automatic with capped backoff; busy/takenOver wait for the
// user (takeOver). A fatal engine error is no longer a connection state — the
// socket stays up and the session returns to the picker with the error shown
// there (see `connectError`).
export type ConnectionStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  // Another browser holds the session slot (claim answered 409), or, on a page
  // showing a display in a tab of its own, another tab shows that display (4003).
  | "busy"
  // This socket was evicted by a takeover (close code 4001), or, on a page showing
  // a display in a tab of its own, another tab took that display over (4004).
  | "takenOver"
  // The session could not be opened for a reason waiting cannot change, so nothing
  // is in flight and nothing is scheduled. Its own state because the alternative was
  // leaving "Connecting…" up over a connection that had stopped being attempted,
  // with no way out but a reload; the overlay offers Retry on this one.
  | "failed"
  // A page showing a display in a tab of its own (`/display/2`) whose display the
  // session does not show there: All Displays is not chosen, the target has none,
  // or there is no session in this browser. Nothing is attempted until Retry.
  | "unavailable"
  // A page showing a display in a tab of its own that was asked to stop, by its
  // menu's Disconnect: nothing is attempted until Connect.
  | "idle"
  // The gateway is another version than this page (gatewayVersion.ts). Apart from
  // "failed" because trying again cannot change it: the overlay offers Reload.
  | "stale";

// Close code sent when another browser force-claims the slot.
const CLOSE_EVICTED = 4001;
// Close codes a display socket opened in a tab of its own is refused or let go
// with: not this browser's session (4000), or a display the session no longer
// shows in a tab (4002), as well as 4001 above — or one another tab shows (4003)
// or took over (4004).
const CLOSE_INVALID = 4000;
const CLOSE_UNSUPPORTED = 4002;
const CLOSE_IN_USE = 4003;
const CLOSE_TAKEN = 4004;
// The display a page shows unless it is one opened in a tab of its own.
const FIRST_DISPLAY = 1;

interface Connection {
  tabDisplay: number | null;
  openSession(sessionId: string): WebSocket;
  input(socket: WebSocket | null): void;
  display(socket: WebSocket | null): void;
  attached(): void;
  disconnected(): void;
  frame(data: ArrayBuffer): void;
  control(text: string): void;
  clear(reconnecting: boolean): void;
  endPicture(): void;
  status(status: ConnectionStatus): void;
  error(reason: string | null): void;
  unauthorized(): void;
  deadline(at: number | null): void;
  claim?: ReturnType<typeof createSessionClaim>;
  tabId?: typeof tabId;
  openDisplay?: (
    display: number,
    tab: { id: string; takeover: boolean } | null,
  ) => WebSocket;
  schedule?: typeof after;
}

// One owner per effect. At most one claim/name lookup, socket pair or retry is
// active. An explicit restart or release invalidates work before closing it.
export function createDesktopConnection(target: Connection) {
  const {
    tabDisplay,
    claim = createSessionClaim(),
    tabId: name = tabId,
    openDisplay = (display, tab) =>
      new WebSocket(gatewayDisplaySocketUrl(display, tab)),
  } = target;
  let disposed = false;
  let pending: AbortController | null = null;
  let session: WebSocket | null = null;
  let display: WebSocket | null = null;
  let sessionId: string | null = null;
  const reconnect = createReconnect(
    {
      connect: () => {
        void connect(false);
      },
      deadline: target.deadline,
      report: target.error,
    },
    target.schedule,
  );

  function retry(reason?: string) {
    target.clear(true);
    target.status("reconnecting");
    reconnect.retry(reason);
  }

  function finish(
    status: "takenOver" | "busy" | "failed" | "stale" | "unavailable" | "idle",
    reason: string | null = null,
  ) {
    sessionId = null;
    target.clear(false);
    target.endPicture();
    target.error(reason);
    target.status(status);
  }

  function detachDisplay() {
    const socket = display;
    if (socket) {
      display = null;
      target.display(null);
      if (tabDisplay !== null) {
        target.input(null);
        target.disconnected();
      }
    }
    return socket;
  }

  function detachSession() {
    const socket = session;
    if (socket) {
      session = null;
      target.input(null);
      target.disconnected();
    }
    return socket;
  }

  function stop() {
    pending?.abort();
    pending = null;
    reconnect.reset();
    sessionId = null;
    const control = detachSession();
    const picture = detachDisplay();
    control?.close();
    picture?.close();
  }

  function tabClosed(number: number, code: number) {
    switch (code) {
      case CLOSE_IN_USE:
        finish("busy");
        break;
      case CLOSE_TAKEN:
        finish("takenOver");
        break;
      case CLOSE_INVALID:
        finish("unavailable", t("session.tab.noSession"));
        break;
      case CLOSE_EVICTED:
      case CLOSE_UNSUPPORTED:
        finish("unavailable", t("session.tab.notShown", { display: number }));
        break;
      default:
        retry();
    }
  }

  function displayClosed(socket: WebSocket, code: number) {
    if (display !== socket) {
      return;
    }
    detachDisplay();
    if (tabDisplay !== null) {
      tabClosed(tabDisplay, code);
    } else if (code !== CLOSE_EVICTED) {
      // Rebuild the pair through the session's close handler. On eviction the
      // session must be allowed to receive its own authoritative close code.
      session?.close();
    }
  }

  function attached() {
    target.status("connected");
    target.attached();
  }

  function attachDisplay(socket: WebSocket) {
    display = socket;
    socket.binaryType = "arraybuffer";
    target.display(socket);
    if (tabDisplay !== null) {
      target.input(socket);
    }
    socket.onclose = (ev) => displayClosed(socket, ev.code);
    // Even a refused tab receives an open event. Wait for its first message.
    let waitingForTab = tabDisplay !== null;
    socket.onmessage = ({ data }) => {
      if (display !== socket) {
        return;
      }
      if (waitingForTab) {
        waitingForTab = false;
        attached();
      }
      if (typeof data === "string") {
        target.control(data);
      } else if (data instanceof ArrayBuffer) {
        target.frame(data);
      }
    };
  }

  function attachSession(id: string) {
    const socket = target.openSession(id);
    session = socket;
    sessionId = id;
    target.input(socket);
    socket.onopen = () => {
      if (session === socket) {
        attached();
      }
    };
    socket.onmessage = ({ data }) => {
      if (session === socket && typeof data === "string") {
        target.control(data);
      }
    };
    socket.onclose = ({ code }) => {
      if (session !== socket) {
        return;
      }
      detachSession();
      detachDisplay()?.close();
      if (code === CLOSE_EVICTED) {
        finish("takenOver");
      } else {
        retry();
      }
    };
    // The display is authenticated by the gateway itself, never by the claim.
    attachDisplay(openDisplay(FIRST_DISPLAY, null));
  }

  function handleClaim(result: ClaimResult) {
    switch (result.kind) {
      case "claimed":
        attachSession(result.sessionId);
        break;
      case "unauthorized":
        sessionId = null;
        target.clear(false);
        target.unauthorized();
        break;
      case "retry":
        retry(result.reason);
        break;
      case "busy":
        finish("busy");
        break;
      case "failed":
      case "stale":
        finish(result.kind, result.reason);
        break;
      case "cancelled":
        break;
    }
  }

  async function open(force: boolean, signal: AbortSignal) {
    if (tabDisplay !== null) {
      const id = await name();
      if (!signal.aborted) {
        attachDisplay(openDisplay(tabDisplay, { id, takeover: force }));
      }
    } else {
      const result = await claim(force, signal);
      if (!signal.aborted) {
        handleClaim(result);
      }
    }
  }

  async function connect(force: boolean) {
    if (disposed) {
      return;
    }
    pending = new AbortController();
    const { signal } = pending;
    try {
      await open(force, signal);
    } catch (cause) {
      // A synchronous open failure can leave half a pair to dispose.
      if (!signal.aborted) {
        stop();
        finish(
          "failed",
          cause instanceof Error ? cause.message : t("session.noAnswer"),
        );
      }
    } finally {
      if (pending?.signal === signal) {
        pending = null;
      }
    }
  }

  return {
    start(force: boolean) {
      if (disposed) {
        return;
      }
      stop();
      target.clear(false);
      target.error(null);
      target.status("connecting");
      return connect(force);
    },
    releaseTab() {
      if (!disposed && tabDisplay !== null) {
        stop();
        finish("idle");
      }
    },
    dispose() {
      disposed = true;
      stop();
    },
    controlReceived: reconnect.attached,
    get sessionId() {
      return sessionId;
    },
    get sessionSocket() {
      return session;
    },
    get displaySocket() {
      return display;
    },
  };
}
