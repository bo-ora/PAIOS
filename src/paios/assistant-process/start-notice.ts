import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { isStorageFailure } from "../knowledge/storage-failure.js";
import { runFolder } from "./instance.js";

/**
 * What the assistant said at its start about a cloud model. Its own words go
 * to the log, or to another terminal, so they are kept for whoever starts it.
 */

function noticePath(dataRoot: string): string {
  return join(runFolder(dataRoot), "model-notice.json");
}

/** Keeps the notice of this process, an empty one too. */
export function keepStartNotice(dataRoot: string, notice: string): void {
  try {
    writeFileSync(
      noticePath(dataRoot),
      `${JSON.stringify({ pid: process.pid, notice })}\n`,
      { mode: 0o600 },
    );
  } catch (error) {
    // A full disk must not end the assistant.
    if (!isStorageFailure(error)) {
      throw error;
    }
  }
}

/** The notice of the assistant with this process id; undefined if it kept none. */
export function readStartNotice(
  dataRoot: string,
  pid: number | undefined,
): string | undefined {
  try {
    const kept = JSON.parse(readFileSync(noticePath(dataRoot), "utf8")) as {
      pid: number;
      notice: string;
    };
    return kept.pid === pid ? kept.notice : undefined;
  } catch {
    return undefined;
  }
}
