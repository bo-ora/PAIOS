import type { EventEmitter } from "node:events";

const names = ["SIGINT", "SIGTERM"] as const;

/**
 * Ends the process with status 0, so that a login service does not take it for a
 * failure and start it again. `process.exit` alone would first wait for a
 * transcription, which blocks its thread; another program in place of this one
 * leaves at once.
 */
function endAtOnce(): void {
  process.execve?.("/bin/sh", ["sh", "-c", "exit 0"], {});
  process.exit(0);
}

/**
 * Turns the first request to stop into an abort signal. A second one ends the
 * process at once.
 */
export function stopOnSignals(
  source: EventEmitter = process,
  end: () => void = endAtOnce,
): {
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
    if (controller.signal.aborted) {
      end();
    }
    controller.abort();
  };
  for (const name of names) {
    source.on(name, stop);
  }
  return { signal: controller.signal, release };
}
