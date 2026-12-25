import {
  isStorageFailure,
  storageFailureReason,
} from "../knowledge/storage-failure.js";
import type { Log } from "../logging.js";
import { workspaceKey, type InboundUpdate } from "./messaging.js";
import type { Spool } from "./spool.js";

/**
 * Makes an update safe before it is acknowledged (ADR-0009 §3): in the store,
 * or in the spool while the store is away. Nothing overtakes the spool.
 */
export interface Intake {
  /** Returns once the update survives a crash; throws when it does not. */
  take(update: InboundUpdate): Promise<void>;
  /** Stores what waits in the spool; false while the store is still away. */
  drain(): Promise<boolean>;
}

export function createIntake(options: {
  spool: Spool;
  /** Throws a storage failure, and only that, for an update to try again. */
  store: (update: InboundUpdate) => Promise<void>;
  log: Log;
}): Intake {
  const { spool, store, log } = options;
  /** Why the store is away. Each try waits for a lock, so not every update does. */
  let away: string | undefined;

  async function tryStore(update: InboundUpdate): Promise<boolean> {
    try {
      await store(update);
      away = undefined;
      return true;
    } catch (error) {
      if (!isStorageFailure(error)) {
        throw error;
      }
      away = storageFailureReason(error);
      return false;
    }
  }

  return {
    async take(update) {
      if (spool.size() === 0 && (await tryStore(update))) {
        return;
      }
      spool.put(update);
      log({
        event: update.kind === "membership" || update.kind === "migration"
          ? update.kind
          : "message",
        workspace: workspaceKey(update.workspace),
        outcome: "queued",
        ...(away === undefined ? {} : { reason: away }),
      });
    },

    async drain() {
      for (
        let update = spool.next();
        update !== undefined;
        update = spool.next()
      ) {
        if (!(await tryStore(update))) {
          return false;
        }
        spool.remove(update);
      }
      return true;
    },
  };
}
