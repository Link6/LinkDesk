import { after } from "./timer.ts";

const MAX_RETRY_DELAY_MS = 15_000;
const ATTEMPTS_BEFORE_REPORTING = 4;

interface Reconnect {
  connect(): void;
  deadline(at: number | null): void;
  report(reason: string): void;
}

// Each desktop or display tab owns a single retry. A failed attempt keeps
// retrying indefinitely, but after four consecutive failures we also show
// the cause. Reset the budget on the first control message, not socket open:
// a connection that immediately closes must still back off.
export function createReconnect(target: Reconnect, schedule = after) {
  let attempts = 0;
  let cancel: (() => void) | undefined;

  function retry(reason?: string) {
    if (cancel) {
      return;
    }
    if (reason && attempts >= ATTEMPTS_BEFORE_REPORTING) {
      target.report(reason);
    }
    const delay = Math.min(1000 * 2 ** attempts, MAX_RETRY_DELAY_MS);
    attempts += 1;
    target.deadline(Date.now() + delay);
    cancel = schedule(delay, () => {
      cancel = undefined;
      target.deadline(null);
      target.connect();
    });
  }

  function reset() {
    cancel?.();
    cancel = undefined;
    attempts = 0;
    target.deadline(null);
  }

  return {
    retry,
    reset,
    attached() {
      attempts = 0;
    },
  };
}
