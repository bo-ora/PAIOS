import type { EventEmitter } from "node:events";

const names = ["SIGINT", "SIGTERM"] as const;

/**
 * Turns the first request to stop into an abort signal. The listeners are gone
 * then, so a second request ends the process at once, as the system does it.
 */
export function stopOnSignals(source: EventEmitter = process): {
  signal: AbortSignal;
  release: () => void;
} {
  const controller = new AbortController();
  const release = (): void => {
    for (const name of names) {
      source.off(name, stop);
    }
  };
  const stop = (): void => {
    release();
    controller.abort();
  };
  for (const name of names) {
    source.on(name, stop);
  }
  return { signal: controller.signal, release };
}
