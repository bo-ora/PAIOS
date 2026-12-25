import {
  isStorageFailure,
  storageFailureReason,
} from "../knowledge/storage-failure.js";
import type { Log } from "../logging.js";
import { Grant, type Capability, type People, type Person } from "../people/people.js";
import type { Clock } from "../scheduler/clock.js";
import type { Scheduler } from "../scheduler/scheduler.js";
import {
  workspaceKey,
  type MessagingProvider,
  type Workspace,
} from "../telegram/messaging.js";
import { failureReason, pauseAfter } from "../telegram/retry.js";
import { splitReply } from "../telegram/split-reply.js";
import { addDays } from "../time-zone.js";
import { nextBrief, type BriefSchedule } from "./schedule.js";
import { composeBrief, type BriefSources } from "./sections.js";

/**
 * Sends the owner one brief a day (ADR-0009 §7). It goes to the private chat of
 * the owner whom the settings name; no stored or generated value has a say in
 * that. It is sent first and marked afterwards: a crash in between repeats it.
 */

export interface MorningBriefDeps {
  schedule: BriefSchedule;
  people: Pick<People, "owner" | "authorize">;
  /** What the brief is made from, for the owner's private chat. */
  sources: (workspace: Workspace) => BriefSources;
  clock: Clock;
  timeZone: string;
  provider: Pick<MessagingProvider, "sendReply" | "maxReplyLength">;
  log?: Log;
  signal?: AbortSignal;
}

/** A brief under way; lost at a restart, which only makes it anew. */
interface Progress {
  date: string;
  /** What is left to send. */
  parts: string[];
  emailUntil: string | undefined;
  failures: number;
  /** No other try before this time. */
  retryAt: number;
}

/** Said wherever the owner learns that a subscription serves the private chat. */
export const briefNotice =
  "For the morning brief, your own messages of the last seven days in your private chat go there once a day too, without a question from you.";

export function createMorningBrief(deps: MorningBriefDeps): Scheduler {
  const { schedule, people, clock, timeZone, provider, signal } = deps;
  let underway: Progress | undefined;
  let isStoreAway = false;
  let running: Promise<boolean> | undefined;

  function grantOf<C extends Capability>(owner: Person, capability: C): Grant<C> {
    const decision = people.authorize(owner, capability);
    Grant.require(decision, capability);
    return decision;
  }

  async function compose(
    owner: Person,
    workspace: Workspace,
    date: string,
    emailUntil: string | undefined,
  ): Promise<Progress> {
    const now = clock.now();
    const brief = await composeBrief(
      {
        ask: grantOf(owner, "ask"),
        calendar: grantOf(owner, "calendar"),
        email: grantOf(owner, "email"),
        reminders: grantOf(owner, "reminders"),
      },
      deps.sources(workspace),
      { date, now, ...(emailUntil === undefined ? {} : { emailUntil }) },
    );
    for (const { section, reason } of brief.failures) {
      deps.log?.({
        event: `brief ${section}`,
        outcome: "error",
        workspace: workspaceKey(workspace),
        reason,
      });
    }
    return {
      date,
      parts: splitReply(brief.text, provider.maxReplyLength),
      emailUntil: brief.isEmailRead ? now.toISOString() : undefined,
      failures: 0,
      retryAt: 0,
    };
  }

  async function deliver(progress: Progress, workspace: Workspace): Promise<void> {
    const report = (outcome: string, reason?: string): void =>
      deps.log?.({
        event: "brief",
        outcome,
        workspace: workspaceKey(workspace),
        ...(reason === undefined ? {} : { reason }),
      });
    try {
      for (let [part] = progress.parts; part !== undefined; [part] = progress.parts) {
        await provider.sendReply({ workspace, text: part });
        progress.parts.shift();
      }
    } catch (error) {
      // Tried again until the day is over; then comes the brief of the next.
      progress.failures += 1;
      progress.retryAt =
        clock.now().getTime() + pauseAfter(error, progress.failures);
      if (progress.failures === 1) {
        report("waiting", failureReason(error));
      }
      return;
    }
    schedule.settle(progress.date, progress.emailUntil);
    underway = undefined;
    report("delivered");
  }

  async function run(): Promise<boolean> {
    const owner = people.owner();
    if (owner === undefined) {
      return true;
    }
    try {
      const state = schedule.read();
      const now = clock.now();
      const { date, isDue } = nextBrief(state, now, timeZone);
      if (state.lastDate === undefined && !isDue) {
        // From now on a brief that does not come has been missed.
        schedule.settle(addDays(date, -1));
      }
      if (isDue) {
        const workspace: Workspace = { channel: "telegram", chatId: owner.id };
        if (underway?.date !== date) {
          underway = await compose(owner, workspace, date, state.emailUntil);
        }
        // What could not be read because of the stop is read at the next start.
        if (signal?.aborted !== true && clock.now().getTime() >= underway.retryAt) {
          await deliver(underway, workspace);
        }
      }
      isStoreAway = false;
      return true;
    } catch (error) {
      if (!isStoreAway) {
        deps.log?.({
          event: "brief",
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
