// The tab a display is shown in beside the session's page, found again by name.
//
// The session page opens it by a window name rather than as a new tab each time,
// so a second click on the link shows the tab already open instead of opening
// another, which would only be told the display is in use. A name is found from
// the page that opened the tab, and from that page reloaded; a `/display/N` the
// user opened by hand has no name and is not found.
//
// Finding a tab by name means opening it without `noopener`, and a tab opened so
// starts with a copy of this page's `sessionStorage`, the session token included,
// and a reference to this page. The display's page drops both as it loads
// (`standAlone`): it claims nothing and is let in by the login cookie alone. The
// reference is made again each time the tab is found, and dropped here then.
import {
  GATEWAY_ORIGIN,
  gatewayPath,
  gatewayScoped,
  gatewayUrl,
} from "./gateway.ts";
import { displayInDesktop } from "./linkDesk.ts";

/** The page of the display shown in tab `tab`. */
export function displayTabUrl(tab: number): string {
  return gatewayUrl(`/display/${tab}`);
}

/**
 * The window name the tab showing display `tab` is opened under: the gateway's,
 * so another gateway on the origin opening its own display's tab does not find
 * this one by name and take it away to its own address.
 */
export function displayTabName(tab: number): string {
  return gatewayScoped(`zdesk-display-${tab}`);
}

/** As much of a window as finding a display's tab takes. */
export interface TabWindow {
  location: { origin: string; pathname: string; replace(url: string): void };
  opener: unknown;
  focus(): void;
}

/**
 * Bring the tab showing display `tab` to the front, opening it where there is
 * none. Called from a click, which is what lets a browser open and focus it.
 * False where the browser opened nothing.
 */
export function showDisplayTab(
  tab: number,
  open: (url: string, name: string) => TabWindow | null = (url, name) =>
    window.open(url, name),
): boolean {
  if (displayInDesktop(tab)) {
    return true;
  }
  // No address: a tab of this name is returned as it is, not loaded again, and
  // a new one starts blank.
  const shown = open("", displayTabName(tab));
  if (!shown) {
    return false;
  }
  let there = false;
  try {
    there =
      shown.location.origin === GATEWAY_ORIGIN &&
      gatewayPath(shown.location.pathname)?.replace(/\/$/, "") ===
        `/display/${tab}`;
  } catch {
    // The tab was since taken to another site, whose address is not ours to read.
  }
  if (there) {
    // Finding the tab made this page its opener again, which its page let go of
    // as it loaded and does not load again to let go of now.
    shown.opener = null;
  } else {
    shown.location.replace(displayTabUrl(tab));
  }
  shown.focus();
  return true;
}

/**
 * On a display's page as it loads: let go of what the page that opened it left
 * with it, `keys` of its storage and the reference to it.
 */
export function standAlone(keys: string[]): void {
  try {
    for (const key of keys) {
      sessionStorage.removeItem(key);
    }
  } catch {
    // Storage blocked: nothing was copied into it either.
  }
  window.opener = null;
}

// This tab's name for itself on the sockets of a display it shows in a tab of
// its own, per tab like the claim: a reload keeps it, so the gateway lets the
// tab back in, and another tab has another.
const TAB_KEY = gatewayScoped("zdesk.displayTab");

// How long a page waits for the lock on a name it found in its storage: a
// reload's last document may not have let go of it yet, and a duplicated tab's
// original never will.
const TAB_LOCK_WAIT_MS = 500;

// Whether `id` is this page's alone: a duplicated tab starts with a copy of the
// storage it was made from, the name included, and the page it was copied from
// still holds the name's lock. Held for the page's life, so a reload, whose last
// document lets go of it, gets it again. True only once the lock is this page's:
// where there are no locks to ask (a page not served securely has none), or
// asking fails, a name found in storage is not known to be this tab's, and the
// page takes a new one.
function tabIdIsFree(id: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      navigator.locks
        .request(
          `${TAB_KEY}.${id}`,
          { signal: AbortSignal.timeout(TAB_LOCK_WAIT_MS) },
          () => {
            resolve(true);
            // Never settles: the lock goes with the page.
            return new Promise<void>(() => {});
          },
        )
        // Still held when the wait ran out, so another page's, or not answered.
        .catch(() => resolve(false));
    } catch {
      resolve(false);
    }
  });
}

function makeTabId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    // No secure context: a name only has to differ from another tab's.
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
}

async function nameTab(): Promise<string> {
  let kept: string | null = null;
  try {
    kept = sessionStorage.getItem(TAB_KEY);
  } catch {
    // Storage blocked: a name for this page load, so a reload is another tab's.
  }
  if (kept && (await tabIdIsFree(kept))) {
    return kept;
  }
  const made = makeTabId();
  await tabIdIsFree(made);
  try {
    sessionStorage.setItem(TAB_KEY, made);
  } catch {
    // Storage blocked: kept in `tabName` for as long as this page is.
  }
  return made;
}

// Named once for the page, so every socket it opens presents the same name.
let tabName: Promise<string> | null = null;

export function tabId(): Promise<string> {
  tabName ??= nameTab();
  return tabName;
}
