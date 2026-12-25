import {
  copyFileSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  renameSync,
  statSync,
  truncateSync,
} from "node:fs";
import { join } from "node:path";

import { runFolder } from "./instance.js";

/** The log of the assistant in the background; only its owner reads it. */

const largestLogBytes = 5 * 1024 * 1024;

export function logPath(dataRoot: string): string {
  return join(runFolder(dataRoot), "assistant.log");
}

/** Opens the log for appending; a large one makes room and is kept once. */
export function openLog(dataRoot: string): { file: number; startsAt: number } {
  mkdirSync(runFolder(dataRoot), { recursive: true, mode: 0o700 });
  const path = logPath(dataRoot);
  if (existsSync(path) && statSync(path).size > largestLogBytes) {
    renameSync(path, `${path}.old`);
  }
  const file = openSync(path, "a", 0o600);
  return { file, startsAt: statSync(path).size };
}

/**
 * The same for a log the login service has opened. That file stays the one this
 * process writes to, so it is copied and emptied rather than renamed. Without
 * effect when the output of this process goes elsewhere.
 */
export function makeRoomInOwnLog(dataRoot: string): void {
  const path = logPath(dataRoot);
  if (!existsSync(path)) {
    return;
  }
  const log = statSync(path);
  const output = fstatSync(process.stdout.fd);
  if (
    log.ino === output.ino &&
    log.dev === output.dev &&
    log.size > largestLogBytes
  ) {
    copyFileSync(path, `${path}.old`);
    truncateSync(path);
  }
}
