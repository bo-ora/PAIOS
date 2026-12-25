import {
  isStorageFailure,
  storageFailureReason,
} from "../knowledge/storage-failure.js";
import type { Log, LogEvent } from "../logging.js";
import { workspaceKey, type MessagingProvider } from "../telegram/messaging.js";
import {
  failureReason,
  isRetryable,
  pause,
  pauseAfter,
} from "../telegram/retry.js";
import { splitReply } from "../telegram/split-reply.js";
import { localTime } from "../time-zone.js";
import type { Clock } from "./clock.js";
import type { Reminder, ReminderStore } from "./reminders.js";

/**
 * Delivers what is due (ADR-0009 §7). Everything it knows is in the store, so a
 * reminder that came due while the system was off is sent at the next start. It
 * is sent first and marked afterwards: a crash in between repeats it once.
 */

export interface SchedulerDeps {
  reminders: ReminderStore;
  clock: Clock;
  provider: Pick<MessagingProvider, "sendReply" | "maxReplyLength">;
  log?: Log;
}

export interface Scheduler {
  /** Sends what is due now. Never rejects; false when the store is away. */
  tick(): Promise<boolean>;
}

/** Later than this, a reminder says when it was due. */
const lateAfterMilliseconds = 60_000;
/**
 * A chat that refuses may have moved to a new id, with the notice of it still on
 * its way; for this long after the due time that is waited for.
 */
const giveUpAfterMilliseconds = 24 * 60 * 60 * 1_000;

/** What is under way for one reminder; lost at a restart, which only repeats. */
interface Progress {
  /** What is left to send, once a first part was sent. */
  parts: string[] | undefined;
  failures: number;
  /** No other try before this time. */
  retryAt: number;
}

function wording({ text, dueAt, timeZone }: Reminder, now: Date): string {
  const reminder = `⏰ Reminder: ${text}`;
  return now.getTime() - Date.parse(dueAt) <= lateAfterMilliseconds
    ? reminder
    : `${reminder}\n\nThis comes late: it was due at ${localTime(dueAt, timeZone)} (${timeZone}).`;
}

export function createScheduler(deps: SchedulerDeps): Scheduler {
  const { reminders, clock, provider } = deps;
  const underway = new Map<string, Progress>();
  let isStoreAway = false;
  let running: Promise<boolean> | undefined;

  function report(reminder: Reminder, outcome: string, reason?: string): void {
    const event: LogEvent = {
      event: "reminder",
      outcome,
      workspace: workspaceKey(reminder.workspace),
      ...(reason === undefined ? {} : { reason }),
    };
    deps.log?.(event);
  }

  function settle(
    reminder: Reminder,
    state: "delivered" | "undeliverable",
    reason?: string,
  ): void {
    reminders.settle(reminder.id, state, clock.now());
    underway.delete(reminder.id);
    report(reminder, state, reason);
  }

  async function deliver(reminder: Reminder): Promise<void> {
    const now = clock.now();
    const progress = underway.get(reminder.id) ?? {
      parts: undefined,
      failures: 0,
      retryAt: 0,
    };
    // It may have been cancelled while others were being sent.
    if (now.getTime() < progress.retryAt || !reminders.isScheduled(reminder.id)) {
      return;
    }
    underway.set(reminder.id, progress);
    try {
      const parts =
        progress.parts ??
        splitReply(wording(reminder, now), provider.maxReplyLength);
      for (let [part] = parts; part !== undefined; [part] = parts) {
        await provider.sendReply({ workspace: reminder.workspace, text: part });
        parts.shift();
        progress.parts = parts;
      }
    } catch (error) {
      const isGivenUp =
        !isRetryable(error) &&
        now.getTime() - Date.parse(reminder.dueAt) >= giveUpAfterMilliseconds;
      if (isGivenUp) {
        settle(reminder, "undeliverable", failureReason(error));
        return;
      }
      progress.failures += 1;
      progress.retryAt = now.getTime() + pauseAfter(error, progress.failures);
      if (progress.failures === 1) {
        report(reminder, "waiting", failureReason(error));
      }
      return;
    }
    settle(reminder, "delivered");
  }

  async function run(): Promise<boolean> {
    try {
      const chats = new Map<string, Reminder[]>();
      for (const reminder of reminders.due(clock.now())) {
        const key = workspaceKey(reminder.workspace);
        chats.set(key, [...(chats.get(key) ?? []), reminder]);
      }
      // Side by side: a chat that answers slowly holds up no other.
      const results = await Promise.allSettled(
        [...chats.values()].map(async (due) => {
          for (const reminder of due) {
            await deliver(reminder);
          }
        }),
      );
      for (const result of results) {
        if (result.status === "rejected") {
          throw result.reason;
        }
      }
      isStoreAway = false;
      return true;
    } catch (error) {
      if (!isStoreAway) {
        deps.log?.({
          event: "reminders",
          outcome: "waiting",
          reason: isStorageFailure(error)
            ? storageFailureReason(error)
            : failureReason(error),
        });
      }
      isStoreAway = true;
      return false;
    }
  }

  return {
    tick() {
      running ??= run().finally(() => {
        running = undefined;
      });
      return running;
    },
  };
}

/** How exact a reminder is. */
const tickMilliseconds = 5_000;
/** Waiting for a locked store holds up the whole process, so not as often. */
const tickMillisecondsWithoutStore = 60_000;

/** Ticks until the signal says to stop; resolves when the last tick is over. */
export async function runScheduler(
  scheduler: Scheduler,
  signal: AbortSignal,
  interval = tickMilliseconds,
): Promise<void> {
  while (!signal.aborted) {
    const isStoreThere = await scheduler.tick();
    await pause(isStoreThere ? interval : tickMillisecondsWithoutStore, signal);
  }
}
