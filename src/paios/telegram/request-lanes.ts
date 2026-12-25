import type { Log } from "../logging.js";
import {
  workspaceKey,
  type MessagingProvider,
  type Workspace,
} from "./messaging.js";
import {
  workspaceOf,
  type AssistantRequestRow,
  type RequestQueue,
  type StoredReply,
} from "./request-queue.js";
import {
  failureReason,
  isRetryable,
  withRetry,
  type RetryOptions,
} from "./retry.js";
import { splitReply } from "./split-reply.js";

const fileRefused = "I made a file for you, but Telegram did not accept it.";

/** What came of a request. */
export interface Finding {
  outcome: string;
  reply?: StoredReply;
  /** For the log: why it failed, in words that quote nobody. */
  reason?: string;
}

/**
 * Works on the waiting requests (ADR-0009 §3): one at a time per lane, the
 * lanes side by side. What cannot be done now stays for a later `wake`.
 */
export interface RequestLanes {
  /** Starts every lane that has work and is not running. */
  wake(): void;
  /** Resolves when no lane is running. */
  idle(): Promise<void>;
}

export function createRequestLanes(options: {
  queue: RequestQueue;
  provider: Pick<MessagingProvider, "sendReply" | "sendFile" | "maxReplyLength">;
  /** Throws only when the request is to be tried again later. */
  work: (request: AssistantRequestRow) => Promise<Finding>;
  serves: (lane: string) => boolean;
  /**
   * Hears of every request that was finished, with what came of it: `handled`
   * only when the work was done and its whole reply was sent, also when the
   * reply was worked out before a restart or a failed sending. The request is
   * off the queue by then.
   */
  finished?: (row: AssistantRequestRow, outcome: string) => void | Promise<void>;
  log: Log;
  retry: RetryOptions;
}): RequestLanes {
  const { queue, provider, work, serves, log, retry } = options;
  const running = new Map<string, Promise<void>>();
  /** Requests whose waiting is in the log already. */
  const reported = new Set<string>();

  /** False when the provider refuses it for good. */
  async function got(sending: () => Promise<void>): Promise<boolean> {
    try {
      await withRetry(sending, retry);
      return true;
    } catch (error) {
      if (isRetryable(error)) {
        throw error;
      }
      return false;
    }
  }

  /** False when the provider refuses the reply, or its file, for good. */
  async function send(
    { id, sentParts }: AssistantRequestRow,
    workspace: Workspace,
    { text, actions, file }: StoredReply,
  ): Promise<boolean> {
    const parts = splitReply(text, provider.maxReplyLength);
    const sends = [
      ...(file === undefined
        ? []
        : [() => provider.sendFile({ workspace, file })]),
      ...parts.map((part, index) => () => {
        const isLast = index === parts.length - 1;
        return provider.sendReply({
          workspace,
          text: part,
          ...(isLast && actions !== undefined ? { actions } : {}),
        });
      }),
    ];
    for (const [index, sending] of sends.entries()) {
      if (index < sentParts) {
        continue;
      }
      if (!(await got(sending))) {
        if (file !== undefined && index === 0) {
          // The words that belong to the file would claim that it came.
          await got(() =>
            provider.sendReply({ workspace, text: fileRefused }),
          );
        }
        return false;
      }
      queue.saveSentParts(id, index + 1);
    }
    return true;
  }

  function report(
    { work }: AssistantRequestRow,
    outcome: string,
    reason?: string,
  ): void {
    log({
      event: work.kind,
      workspace: workspaceKey(workspaceOf(work)),
      outcome,
      ...("recordId" in work ? { recordId: work.recordId } : {}),
      ...(reason === undefined ? {} : { reason }),
    });
  }

  async function handle(row: AssistantRequestRow): Promise<void> {
    let { reply } = row;
    // A reply that waited was saved with what came of its work: sending it
    // now must not turn a failure into something handled.
    let outcome = row.outcome ?? "handled";
    let reason: string | undefined;
    if (reply === undefined) {
      ({ outcome, reply, reason } = {
        reply: undefined,
        reason: undefined,
        ...(await work(row)),
      });
      if (reply !== undefined) {
        // Written down first: sending again must not mean answering again.
        queue.saveReply(row.id, reply, outcome);
      }
    }
    if (reply !== undefined) {
      if (!(await send(row, workspaceOf(row.work), reply))) {
        outcome = "undeliverable";
      }
    }
    queue.finish(row.id);
    reported.delete(row.id);
    report(row, outcome, reason);
    try {
      await options.finished?.(row, outcome);
    } catch (error) {
      // The request is done; whoever listens must not make it look undone.
      log({
        event: "requests",
        outcome: "error",
        reason: failureReason(error),
      });
    }
    // The work may have left more work for another lane.
    wake();
  }

  async function run(lane: string): Promise<void> {
    let row: AssistantRequestRow | undefined;
    try {
      while (retry.signal?.aborted !== true) {
        row = queue.next(lane);
        if (row === undefined) {
          return;
        }
        await handle(row);
      }
    } catch (error) {
      if (row !== undefined && !reported.has(row.id)) {
        reported.add(row.id);
        report(row, "waiting", failureReason(error));
      }
    } finally {
      running.delete(lane);
    }
  }

  function wake(): void {
    if (retry.signal?.aborted === true) {
      return;
    }
    let lanes: string[];
    try {
      lanes = queue.lanes();
    } catch (error) {
      log({
        event: "requests",
        outcome: "waiting",
        reason: failureReason(error),
      });
      return;
    }
    for (const lane of lanes) {
      if (serves(lane) && !running.has(lane)) {
        // Listed before it starts, as it may finish without a pause.
        running.set(lane, Promise.resolve().then(() => run(lane)));
      }
    }
  }

  return {
    wake,
    async idle() {
      while (running.size > 0) {
        await Promise.all(running.values());
      }
    },
  };
}
