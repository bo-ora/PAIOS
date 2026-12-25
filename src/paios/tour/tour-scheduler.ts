import {
  isStorageFailure,
  storageFailureReason,
} from "../knowledge/storage-failure.js";
import type { Log } from "../logging.js";
import type { Clock } from "../scheduler/clock.js";
import type { Scheduler } from "../scheduler/scheduler.js";
import { workspaceKey, type MessagingProvider } from "../telegram/messaging.js";
import { failureReason, isRetryable, pauseAfter } from "../telegram/retry.js";
import { splitReply } from "../telegram/split-reply.js";
import { tourStep } from "./steps.js";
import type { Tour, TourStore } from "./tours.js";

/**
 * Posts the current step of the tour when its text was not sent yet. All it
 * knows is in the store, so a step that became current before a restart is
 * posted after it. The text is sent first and marked afterwards: a crash in
 * between repeats it once. It asks no model.
 */

export interface TourSchedulerDeps {
  tours: TourStore;
  clock: Clock;
  provider: Pick<MessagingProvider, "sendReply" | "maxReplyLength">;
  /**
   * The bot's @name, shown in the examples; without it they show no mention.
   * A function when the name is learned only after the scheduler is made.
   */
  botName?: string | (() => string | undefined);
  log?: Log;
}

/**
 * A chat that refuses may have moved to a new id, with the notice of it still
 * on its way; for this long after the step became due that is waited for.
 */
const giveUpAfterMilliseconds = 24 * 60 * 60 * 1_000;

/** What is under way for one step; lost at a restart, which only repeats. */
interface Progress {
  /** The chat and the step this is about. */
  key: string;
  /** What is left to send, once a first part was sent. */
  parts: string[] | undefined;
  failures: number;
  /** No other try before this time. */
  retryAt: number;
}

export function createTourScheduler(deps: TourSchedulerDeps): Scheduler {
  const { tours, clock, provider } = deps;
  let progress: Progress | undefined;
  let isStoreAway = false;
  let running: Promise<boolean> | undefined;

  function report(tour: Tour, outcome: string, reason?: string): void {
    deps.log?.({
      event: "tour",
      outcome,
      workspace: workspaceKey(tour.workspace),
      ...(reason === undefined ? {} : { reason }),
    });
  }

  async function post(tour: Tour): Promise<void> {
    const now = clock.now().getTime();
    const key = `${workspaceKey(tour.workspace)}:${String(tour.step)}`;
    if (progress?.key !== key) {
      progress = { key, parts: undefined, failures: 0, retryAt: 0 };
    }
    const underway = progress;
    if (now < underway.retryAt) {
      return;
    }
    try {
      const parts =
        underway.parts ??
        splitReply(
          tourStep(tour.step).text(
            typeof deps.botName === "function" ? deps.botName() : deps.botName,
          ),
          provider.maxReplyLength,
        );
      for (let [part] = parts; part !== undefined; [part] = parts) {
        await provider.sendReply({ workspace: tour.workspace, text: part });
        parts.shift();
        underway.parts = parts;
      }
    } catch (error) {
      const isGivenUp =
        !isRetryable(error) &&
        now - Date.parse(tour.changedAt) >= giveUpAfterMilliseconds;
      if (isGivenUp) {
        progress = undefined;
        if (tours.end(tour)) {
          report(tour, "undeliverable", failureReason(error));
        }
        return;
      }
      underway.failures += 1;
      underway.retryAt = now + pauseAfter(error, underway.failures);
      if (underway.failures === 1) {
        report(tour, "waiting", failureReason(error));
      }
      return;
    }
    // False when the step was left while its text was on the way: the step
    // that is current now is still to be posted, at the next tick. When the
    // store is away here, the next tick finds nothing left to send and only
    // marks.
    const isMarked = tours.markPosted(tour);
    progress = undefined;
    if (isMarked) {
      report(tour, "posted");
    }
  }

  async function run(): Promise<boolean> {
    try {
      const tour = tours.active();
      if (tour === undefined) {
        progress = undefined;
      } else if (!tour.posted) {
        await post(tour);
      }
      isStoreAway = false;
      return true;
    } catch (error) {
      if (!isStoreAway) {
        deps.log?.({
          event: "tours",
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
