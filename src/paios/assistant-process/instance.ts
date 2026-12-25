import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { isStorageFailure } from "../knowledge/storage-failure.js";
import type { AssistantPart } from "../telegram/assistant.js";

/**
 * The one assistant of a data folder (ADR-0009 §12). It holds a lock that the
 * system takes away with the process, however that ends, so nothing has to be
 * cleaned up after a crash and no other program is ever mistaken for it. Beside
 * the lock it writes down who it is and how its parts are doing.
 */

export interface AssistantState extends Partial<Record<AssistantPart, boolean>> {
  pid: number;
  startedAt: string;
  /** When the process last had a sign of life to report. */
  seenAt: string;
  /**
   * What the owner is to know of a cloud model, kept current; empty when there
   * is nothing to tell, absent until the assistant has looked.
   */
  modelNotice?: string;
}

export interface Instance {
  /** Notes how a part is doing. */
  report: (part: AssistantPart, isWell: boolean) => void;
  /** Notes what `start` tells the owner of a cloud model. */
  tellOfModel: (notice: string) => void;
  release: () => void;
}

/** Often enough to notice a process that hangs, and easy on the disk. */
const noteEveryMilliseconds = 30_000;
/** Longer than a look at the lock takes. */
const claimTimeoutMilliseconds = 1_000;

export function runFolder(dataRoot: string): string {
  return join(dataRoot, "run");
}

function lockPath(dataRoot: string): string {
  return join(runFolder(dataRoot), "lock.sqlite");
}

function statePath(dataRoot: string): string {
  return join(runFolder(dataRoot), "state.json");
}

/** The primary code of "database is locked". */
function isBusy(error: unknown): boolean {
  const { errcode } = error as { errcode?: unknown };
  return typeof errcode === "number" && (errcode & 0xff) === 5;
}

/** Whether an assistant holds the lock of this data folder now. */
export function isAssistantRunning(dataRoot: string): boolean {
  const path = lockPath(dataRoot);
  if (!existsSync(path)) {
    return false;
  }
  const lock = new DatabaseSync(path, { readOnly: true, timeout: 0 });
  try {
    lock.prepare("SELECT count(*) FROM sqlite_master").get();
    return false;
  } catch (error) {
    if (isBusy(error)) {
      return true;
    }
    throw error;
  } finally {
    lock.close();
  }
}

/** What the last assistant wrote down; it says nothing unless one is running. */
export function readState(dataRoot: string): AssistantState | undefined {
  try {
    return JSON.parse(
      readFileSync(statePath(dataRoot), "utf8"),
    ) as AssistantState;
  } catch {
    return undefined;
  }
}

/** Makes this process the assistant of the folder; undefined when there is one. */
export function claimInstance(dataRoot: string): Instance | undefined {
  mkdirSync(runFolder(dataRoot), { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(lockPath(dataRoot), {
    timeout: claimTimeoutMilliseconds,
  });
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    lock.close();
    if (isBusy(error)) {
      return undefined;
    }
    throw error;
  }

  const path = statePath(dataRoot);
  const startedAt = new Date();
  let state: AssistantState = {
    pid: process.pid,
    startedAt: startedAt.toISOString(),
    seenAt: startedAt.toISOString(),
  };
  let notedAt = 0;

  function note(): void {
    const now = new Date();
    state = { ...state, seenAt: now.toISOString() };
    try {
      const draft = `${path}.new`;
      writeFileSync(draft, `${JSON.stringify(state)}\n`, { mode: 0o600 });
      renameSync(draft, path);
      notedAt = now.getTime();
    } catch (error) {
      // A full disk must not end the assistant; the next note tries again.
      if (!isStorageFailure(error)) {
        throw error;
      }
    }
  }

  // Replaces what a crashed one left.
  note();
  return {
    report(part, isWell) {
      const isNews = state[part] !== isWell;
      state = { ...state, [part]: isWell };
      if (isNews || Date.now() - notedAt >= noteEveryMilliseconds) {
        note();
      }
    },
    tellOfModel(modelNotice) {
      state = { ...state, modelNotice };
      note();
    },
    release() {
      rmSync(path, { force: true });
      lock.close();
    },
  };
}
