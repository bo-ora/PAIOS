import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { syncDirectory, syncFile } from "../durable-files.js";
import type { InboundUpdate } from "./messaging.js";

/**
 * Updates that could not be stored yet (ADR-0009 §3): one file each, on the
 * disk before the update is acknowledged. The names sort in delivery order. A
 * file set aside keeps its content but is not tried again by itself.
 */
export interface Spool {
  /** Putting the same update twice keeps it once. */
  put(update: InboundUpdate): void;
  /** The oldest waiting update, without taking it out. */
  next(): InboundUpdate | undefined;
  remove(update: InboundUpdate): void;
  /** Keeps an update out of the way of those behind it. */
  setAside(update: InboundUpdate): void;
  size(): number;
  asideCount(): number;
}

const waitingSuffix = ".json";
const asideSuffix = ".aside";

export function spoolFolder(dataRoot: string): string {
  return join(dataRoot, "telegram", "spool");
}

function filesIn(folder: string, suffix: string): string[] {
  try {
    return readdirSync(folder)
      .filter((name) => name.endsWith(suffix))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

/** How many messages a data folder holds outside its store. */
export function spooledCount(dataRoot: string): number {
  const folder = spoolFolder(dataRoot);
  return [waitingSuffix, asideSuffix].reduce(
    (count, suffix) => count + filesIn(folder, suffix).length,
    0,
  );
}

export function createSpool(dataRoot: string): Spool {
  const folder = spoolFolder(dataRoot);

  const pathOf = ({ cursor }: InboundUpdate, suffix: string): string =>
    join(folder, `${cursor.padStart(20, "0")}${suffix}`);

  function write(update: InboundUpdate, suffix: string): void {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const path = pathOf(update, suffix);
    const unfinished = `${path}.tmp`;
    writeFileSync(unfinished, JSON.stringify(update), { mode: 0o600 });
    syncFile(unfinished);
    renameSync(unfinished, path);
    syncDirectory(folder);
  }

  function next(): InboundUpdate | undefined {
    for (const name of filesIn(folder, waitingSuffix)) {
      const path = join(folder, name);
      const content = readFileSync(path, "utf8");
      try {
        return JSON.parse(content) as InboundUpdate;
      } catch {
        renameSync(path, `${path.slice(0, -waitingSuffix.length)}${asideSuffix}`);
      }
    }
    return undefined;
  }

  function remove(update: InboundUpdate): void {
    rmSync(pathOf(update, waitingSuffix), { force: true });
  }

  return {
    put: (update) => write(update, waitingSuffix),
    next,
    remove,
    setAside(update) {
      write(update, asideSuffix);
      remove(update);
    },
    size: () => filesIn(folder, waitingSuffix).length,
    asideCount: () => filesIn(folder, asideSuffix).length,
  };
}
