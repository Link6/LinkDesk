import { gatewayFetch, gatewayScoped } from "./gateway.ts";
import { versionMismatch } from "./gatewayVersion.ts";
import { t } from "./i18n/index.ts";

// The slot belongs to one tab at one gateway. Logout and a separate display
// tab both discard the copy they inherited from the session page.
export const SESSION_KEY = gatewayScoped("zdesk.sessionId");

// Storage can be unavailable even when the gateway accepts the login.
// Always ask the gateway to end it and recheck the result, including when
// the response was lost on the way back.
export async function logoutSession(
  check: () => void,
  request = gatewayFetch,
  storage: () => Pick<Storage, "removeItem"> = () => sessionStorage,
) {
  try {
    storage().removeItem(SESSION_KEY);
  } catch {
    // The in-memory claim goes with the mounted desktop.
  }
  try {
    await request("/api/auth/logout", { method: "POST" });
  } catch {
    // A dropped response says nothing about whether logout took effect.
  }
  check();
}

export type ClaimResult =
  | { kind: "claimed"; sessionId: string }
  | { kind: "busy" | "unauthorized" | "cancelled" }
  | { kind: "retry" | "failed" | "stale"; reason: string };

interface ClaimOptions {
  storage?: () => Pick<Storage, "getItem" | "setItem">;
  request?: typeof gatewayFetch;
  page?: string;
}

export function createSessionClaim({
  storage = () => sessionStorage,
  request = gatewayFetch,
  page,
}: ClaimOptions = {}) {
  let sessionId: string | undefined;
  return async (force: boolean, signal: AbortSignal): Promise<ClaimResult> => {
    if (signal.aborted) {
      return { kind: "cancelled" };
    }
    try {
      sessionId ??= storage().getItem(SESSION_KEY) ?? undefined;
    } catch {
      // A blocked sessionStorage still permits reattaching during this mount.
    }
    const result = await postClaim(request, { force, sessionId }, signal, page);
    // A retry, takeover or unmount may have won while the body was arriving.
    if (signal.aborted) {
      return { kind: "cancelled" };
    }
    if (result.kind !== "claimed") {
      return result;
    }
    sessionId = result.sessionId;
    try {
      storage().setItem(SESSION_KEY, sessionId);
    } catch {
      // Keep the in-memory value. Persistence across a reload is unavailable.
    }
    return result;
  };
}

async function postClaim(
  request: typeof gatewayFetch,
  claim: { force: boolean; sessionId: string | undefined },
  signal: AbortSignal,
  page?: string,
): Promise<ClaimResult> {
  let res: Response;
  try {
    res = await request("/api/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(claim),
      signal,
    });
  } catch (cause) {
    return {
      kind: "retry",
      reason: cause instanceof Error ? cause.message : t("session.noAnswer"),
    };
  }

  return readClaim(res, page);
}

async function readClaim(res: Response, page?: string): Promise<ClaimResult> {
  // Check the version even on a refusal, before offering login or takeover.
  const mismatch = versionMismatch(res, page);
  if (mismatch) {
    return { kind: "stale", reason: mismatch };
  }
  if (res.status === 409) {
    return { kind: "busy" };
  }
  if (res.status === 401) {
    return { kind: "unauthorized" };
  }
  if (!res.ok) {
    return {
      kind: "failed",
      reason: t("session.answered", { status: res.status }),
    };
  }
  const body = await res.json().catch(() => null);
  if (typeof body?.sessionId !== "string" || !body.sessionId.trim()) {
    return { kind: "failed", reason: t("session.unreadable") };
  }
  return { kind: "claimed", sessionId: body.sessionId };
}
