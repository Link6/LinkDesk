// The remote plugs in a virtual device on connect. Its sender alone decides
// when the remote is consuming it and the browser needs to open local capture.
interface Sender {
  stop(): void;
}

interface SenderEvents {
  onStopped(reason: string | null): void;
  onStreaming(active: boolean): void;
  onCaptureError(reason: string | null): void;
}

interface CaptureDevice {
  url(): string | null;
  start(url: string, events: SenderEvents): Promise<Sender>;
  unavailable(): string;
  setAvailable(enabled: boolean): void;
  setPlugged(plugged: boolean): void;
  setStreaming(active: boolean): void;
  setError(reason: string | null): void;
}

const FIRST_MS = 1_000;
const LONGEST_MS = 30_000;

function after(delay: number, run: () => void) {
  const timer = setTimeout(run, delay);
  return () => clearTimeout(timer);
}

// The camera and microphone each have one such owner per connection effect.
// Reattachment keeps a live sender or an outstanding encoder check. Stopping
// invalidates both before calling out, even when the sender stops synchronously.
export function createCaptureDevice(device: CaptureDevice, schedule = after) {
  let current: { sender?: Sender } | null = null;
  let cancelRetry: (() => void) | undefined;
  let delay = FIRST_MS;

  function stop() {
    cancelRetry?.();
    cancelRetry = undefined;
    const previous = current;
    current = null;
    previous?.sender?.stop();
    device.setPlugged(false);
    device.setStreaming(false);
  }

  function plug() {
    const url = device.url();
    if (!url || current) {
      return;
    }
    cancelRetry?.();
    cancelRetry = undefined;
    const attempt: { sender?: Sender } = {};
    current = attempt;
    device.setError(null);
    void device
      .start(url, {
        onStopped(reason) {
          if (current !== attempt) {
            return;
          }
          stop();
          if (reason) {
            device.setError(reason);
          } else {
            // The capture socket may close independently of the desktop.
            cancelRetry = schedule(delay, plug);
            delay = Math.min(delay * 2, LONGEST_MS);
          }
        },
        onStreaming(active) {
          if (current === attempt) {
            device.setStreaming(active);
            if (active) {
              delay = FIRST_MS;
            }
          }
        },
        onCaptureError(reason) {
          if (current === attempt) {
            device.setError(reason);
          }
        },
      })
      .then(
        (sender) => {
          if (current !== attempt) {
            sender.stop();
            return;
          }
          attempt.sender = sender;
          device.setPlugged(true);
        },
        (error: unknown) => {
          if (current === attempt) {
            current = null;
            device.setError(
              error instanceof Error ? error.message : device.unavailable(),
            );
          }
        },
      );
  }

  function configure(enabled: boolean) {
    device.setAvailable(enabled);
    if (enabled) {
      plug();
    } else {
      stop();
      device.setError(null);
    }
  }

  return { configure, stop };
}
