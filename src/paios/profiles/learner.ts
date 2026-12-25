import type { Log } from "../logging.js";
import type { People } from "../people/people.js";
import type { Clock } from "../scheduler/clock.js";
import type { Scheduler } from "../scheduler/scheduler.js";
import { ModelOutputError } from "../synthesis/model-error.js";
import type { AnswerSynthesisProvider } from "../synthesis/provider.js";
import { RequestNotReadError } from "../telegram/requests.js";
import { failureReason, pauseAfter } from "../telegram/retry.js";
import { condense, distill, maxNotes, type LearnedEntry } from "./distill.js";
import {
  maxProfileCharacters,
  type ProfileNote,
  type ProfileStore,
} from "./entries.js";

/**
 * Learns in the background from what the trusted people wrote (ADR-0009 §9).
 * What was read is marked in the store, so neither a restart nor a model that
 * is away loses a message.
 */

export interface ProfileLearnerDeps {
  profiles: ProfileStore;
  people: Pick<People, "trusted">;
  /** The local model, whatever model serves the chat. */
  synthesis: Pick<AnswerSynthesisProvider, "structure">;
  clock: Clock;
  log?: Log;
  signal?: AbortSignal;
}

/** Time to edit a message, and for the model to answer the chat first. */
const settlingTime = 10 * 60_000;
/** Between two looks for messages when there was none. */
const idleTime = 60_000;
/** After so many useless answers about one message it is passed over. */
const maxUselessAnswers = 3;

export function createProfileLearner(deps: ProfileLearnerDeps): Scheduler {
  const { profiles, people, synthesis, clock, signal } = deps;
  let restUntil = 0;
  let failures = 0;
  /** Useless answers about the oldest message, one after another. */
  let useless = 0;
  let isWaiting = false;
  let running: Promise<boolean> | undefined;

  const isStopped = (): boolean => signal?.aborted === true;

  /** Where the model cannot tell, the oldest entries go. */
  async function superfluous(
    { personId, workspace }: ProfileNote,
    entries: LearnedEntry[],
  ): Promise<string[]> {
    const added = entries.reduce((sum, { text }) => sum + text.length, 0);
    const known = profiles.read(personId, workspace);
    if (
      added === 0 ||
      known.length === 0 ||
      profiles.sizeOf(personId) + added <= maxProfileCharacters
    ) {
      return [];
    }
    try {
      return await condense(synthesis, known, entries);
    } catch (error) {
      if (error instanceof RequestNotReadError) {
        return [];
      }
      throw error;
    }
  }

  function pauseFor(error: unknown): void {
    failures += 1;
    restUntil = clock.now().getTime() + pauseAfter(error, failures);
    if (!isWaiting) {
      deps.log?.({
        event: "profile",
        outcome: "waiting",
        reason: failureReason(error),
      });
    }
    isWaiting = true;
  }

  async function learnFrom(notes: ProfileNote[], first: ProfileNote): Promise<void> {
    let entries: LearnedEntry[];
    try {
      entries = await distill(synthesis, notes);
    } catch (error) {
      if (!(error instanceof RequestNotReadError)) {
        throw error;
      }
      const { cause } = error;
      const isUseless = cause === undefined || cause instanceof ModelOutputError;
      if (!isUseless || isStopped()) {
        pauseFor(cause ?? error);
        return;
      }
      useless += 1;
      if (useless < maxUselessAnswers) {
        pauseFor(cause ?? error);
        return;
      }
      profiles.learn([first], []);
      deps.log?.({ event: "profile", outcome: "skipped" });
      entries = [];
      notes = [];
    }
    const dropped = await superfluous(first, entries);
    // What was read because of the stop is read again at the next start.
    if (!isStopped() && notes.length > 0) {
      profiles.learn(notes, entries, dropped);
    }
    useless = 0;
    failures = 0;
    isWaiting = false;
  }

  async function run(): Promise<boolean> {
    const now = clock.now();
    if (isStopped() || now.getTime() < restUntil) {
      return true;
    }
    try {
      const notes = profiles.unread(
        people.trusted().map(({ id }) => id),
        new Date(now.getTime() - settlingTime),
        // Alone, so that only the message that causes it is passed over.
        useless === 0 ? maxNotes : 1,
      );
      const [first] = notes;
      if (first === undefined) {
        restUntil = now.getTime() + idleTime;
        isWaiting = false;
        failures = 0;
      } else {
        await learnFrom(notes, first);
      }
      return true;
    } catch (error) {
      pauseFor(error);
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
