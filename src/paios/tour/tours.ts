import type { DatabaseSync } from "node:sqlite";

import { openKnowledgeDatabase } from "../knowledge/database.js";
import { systemClock, type Clock } from "../scheduler/clock.js";
import type { InboundMessage, Workspace } from "../telegram/messaging.js";
import {
  findTourStep,
  lastTourStep,
  tourStep,
  type TourStepKind,
} from "./steps.js";

/**
 * The guided tour on the disk: at most one, in one chat, at one step. A restart
 * finds it where it was. It belongs to a chat and not to a topic. The row holds
 * no text of any message, only the names of the messages that counted.
 */

export interface Tour {
  /** The chat the tour is held in; steps go to its main thread. */
  workspace: Workspace;
  /** The current step, counted from one. */
  step: number;
  /** Whether the text of the current step was sent. */
  posted: boolean;
  /** When the current step last became due to be posted. */
  changedAt: string;
  /**
   * Requests that arrived while the current step was posted, and none is done
   * yet: those that may do the step, and those that ask to skip it. Emptied
   * whenever another step becomes the current one.
   */
  awaited: readonly string[];
  /** The messages that have moved the tour on; none does so twice. */
  counted: readonly string[];
}

/**
 * Something the owner did, as the assistant saw it. A request is reported
 * twice: when it arrives, and when it was handled and its whole reply sent.
 * Only what the owner wrote himself is reported: nothing edited, nothing
 * forwarded, and none of the tour's own commands.
 */
export interface TourEvent {
  kind: "statement" | "voice" | "request-received" | "request-handled";
  workspace: Workspace;
  chatType: "private" | "shared";
  /** Names the message, the same at every delivery of it; see `tourMessageKey`. */
  message: string;
}

/** `advance`: the step is done. `await`: it is done once this request is handled. */
export type TourVerdict = "advance" | "await" | "ignore";

/**
 * Names a message by the delivery that brought it, which is the same every
 * time it is delivered and stays the same when its chat gets a new id.
 */
export function tourMessageKey(
  message: Pick<InboundMessage, "provider" | "cursor">,
): string {
  return `${message.provider}:${message.cursor}`;
}

/**
 * The event a message of the owner makes, if any. `received` is asked when the
 * message is stored, `handled` when its request ended as handled. The caller
 * leaves out the tour's own commands; an edited or forwarded message and one of
 * another person make no event.
 */
export function tourEventOf(
  message: InboundMessage,
  ownerId: string,
  phase: "received" | "handled",
): TourEvent | undefined {
  if (
    message.senderId !== ownerId ||
    message.edited === true ||
    message.forwarded === true
  ) {
    return undefined;
  }
  const kind =
    message.kind === "voice"
      ? "voice"
      : message.addressed
        ? (`request-${phase}` as const)
        : message.kind === "text"
          ? "statement"
          : undefined;
  if (
    kind === undefined ||
    (phase === "handled" && kind !== "request-handled")
  ) {
    return undefined;
  }
  return {
    kind,
    workspace: message.workspace,
    chatType: message.chatType,
    message: tourMessageKey(message),
  };
}

function isSameChat(one: Workspace, other: Workspace): boolean {
  return one.channel === other.channel && one.chatId === other.chatId;
}

function isOfKind(kind: TourStepKind, tour: Tour, event: TourEvent): boolean {
  const isRequest =
    event.kind === "request-received" || event.kind === "request-handled";
  const isInTourChat =
    event.chatType === "shared" && isSameChat(tour.workspace, event.workspace);
  switch (kind) {
    case "silent":
      return event.kind === "statement" && isInTourChat;
    case "voice":
      return event.kind === "voice" && isInTourChat;
    case "answered":
      return isRequest && isInTourChat;
    case "private":
      return isRequest && event.chatType === "private";
    case "closing":
      return false;
  }
}

/**
 * Whether an event finishes the current step. A message counts once. Nothing
 * counts before the step's text was sent, and a request counts only when it
 * arrived after that, so that one sent earlier and handled later moves nothing.
 */
export function judgeTourEvent(tour: Tour, event: TourEvent): TourVerdict {
  if (
    tour.counted.includes(event.message) ||
    !isOfKind(tourStep(tour.step).kind, tour, event)
  ) {
    return "ignore";
  }
  if (event.kind === "request-handled") {
    return tour.awaited.includes(event.message) ? "advance" : "ignore";
  }
  if (!tour.posted) {
    return "ignore";
  }
  return event.kind === "request-received" ? "await" : "advance";
}

/** A chat the owner put the bot in, as `ChatRegistry.list` gives it. */
export interface TourChatCandidate {
  channel: string;
  chatId: string;
  activatedAt: string;
}

/** A candidate that the messaging adapter knows as a group of its own. */
export type TourGroup = TourChatCandidate & Pick<Workspace, "channel">;

/**
 * The group to hold a tour in when none is named: the one activated last.
 * `isGroup` is the messaging adapter's word on what a group is; this module
 * knows no provider's way of telling one from a private chat. Of two activated
 * at the same instant, the one with the greater id.
 */
export function chooseTourChat(
  chats: readonly TourChatCandidate[],
  isGroup: (chat: TourChatCandidate) => chat is TourGroup,
): Workspace | undefined {
  const [latest] = chats
    .filter(isGroup)
    .sort(
      (one, other) =>
        Date.parse(other.activatedAt) - Date.parse(one.activatedAt) ||
        (one.chatId < other.chatId ? 1 : -1),
    );
  return latest === undefined
    ? undefined
    : { channel: latest.channel, chatId: latest.chatId };
}

export interface TourStore {
  /** The tour that runs, if one does. */
  active(): Tour | undefined;
  /**
   * `started`: a new tour at step 1. `reposted`: a tour runs in that chat; its
   * current step is due to be posted again. `moved`: the tour ran in another
   * chat; it is now in this one, at step 1.
   */
  start(workspace: Workspace): {
    outcome: "started" | "reposted" | "moved";
    tour: Tour;
  };
  /** Takes note of an event. Returns the tour when the event moved it on. */
  observe(event: TourEvent): Tour | undefined;
  /**
   * Notes a request to skip the current step, when it arrives: `message` names
   * it. It is kept only while the tour is held in that chat and the text of its
   * current step was sent, so that the request means the step the owner saw.
   */
  requestSkip(workspace: Workspace, message: string): void;
  /**
   * Moves on from the current step, when the tour is held in that chat and is
   * not at its closing step. Returns the tour as it is then, if it was moved.
   * With `message`, only when `requestSkip` noted that request at the step
   * that is still the current one; so a request that waited while the tour
   * moved on skips nothing, and one that is worked on twice skips once.
   */
  skip(workspace: Workspace, message?: string): Tour | undefined;
  /**
   * Ends the tour; false when none ran. With `only`, ends it only while it is
   * still in that chat at that step.
   */
  end(only?: Pick<Tour, "workspace" | "step">): boolean;
  /**
   * Notes that the text of a step was sent, while the tour is still in that
   * chat at that step; false otherwise. The closing step ends the tour.
   */
  markPosted(sent: Pick<Tour, "workspace" | "step">): boolean;
}

interface Row {
  channel: Workspace["channel"];
  chatId: string;
  step: number;
  posted: number;
  changedAt: string;
  awaited: string;
  counted: string;
}

const select = `
  SELECT channel, chat_id AS chatId, step, posted, changed_at AS changedAt,
    awaited, counted
  FROM demo_tours WHERE id = 1
`;

function keys(json: string): string[] {
  const parsed: unknown = JSON.parse(json);
  return Array.isArray(parsed)
    ? parsed.filter((key): key is string => typeof key === "string")
    : [];
}

/**
 * The tour as it is stored. A row whose step the tour does not have, written
 * by another version or by hand, is no tour: it is removed here, so that the
 * tour is over and nothing fails on it again and again.
 */
function readTour(database: DatabaseSync): Tour | undefined {
  const row = database.prepare(select).get() as unknown as Row | undefined;
  if (row !== undefined && findTourStep(row.step) === undefined) {
    database.prepare("DELETE FROM demo_tours WHERE id = 1").run();
    return undefined;
  }
  return row === undefined
    ? undefined
    : {
        workspace: { channel: row.channel, chatId: row.chatId },
        step: row.step,
        posted: row.posted === 1,
        changedAt: row.changedAt,
        awaited: keys(row.awaited),
        counted: keys(row.counted),
      };
}

const whereSent = "id = 1 AND channel = ? AND chat_id = ? AND step = ?";

export function createTourStore(
  dataRoot: string,
  clock: Clock = systemClock,
): TourStore {
  function withDatabase<T>(use: (database: DatabaseSync) => T): T {
    const connection = openKnowledgeDatabase(dataRoot);
    try {
      return use(connection.database);
    } finally {
      connection.close();
    }
  }

  /** Reads and writes as one, so that two changes never build on one reading. */
  function atOnce<T>(use: (database: DatabaseSync) => T): T {
    return withDatabase((database) => {
      database.exec("BEGIN IMMEDIATE");
      try {
        const result = use(database);
        database.exec("COMMIT");
        return result;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    });
  }

  const now = (): string => clock.now().toISOString();

  /** Makes another step the current one, still to be posted. */
  function moveTo(database: DatabaseSync, step: number, counted: readonly string[]): void {
    database
      .prepare(`
        UPDATE demo_tours
        SET step = ?, posted = 0, changed_at = ?, awaited = '[]', counted = ?
        WHERE id = 1
      `)
      .run(step, now(), JSON.stringify(counted));
  }

  function current(database: DatabaseSync): Tour {
    const tour = readTour(database);
    if (tour === undefined) {
      throw new Error("The tour was not stored.");
    }
    return tour;
  }

  return {
    active: () => withDatabase(readTour),

    start: (workspace) =>
      atOnce((database) => {
        const before = readTour(database);
        const { channel, chatId } = workspace;
        if (before === undefined) {
          database
            .prepare(`
              INSERT INTO demo_tours (id, channel, chat_id, step, changed_at)
              VALUES (1, ?, ?, 1, ?)
            `)
            .run(channel, chatId, now());
          return { outcome: "started" as const, tour: current(database) };
        }
        if (isSameChat(before.workspace, workspace)) {
          database
            .prepare("UPDATE demo_tours SET posted = 0, changed_at = ? WHERE id = 1")
            .run(now());
          return { outcome: "reposted" as const, tour: current(database) };
        }
        database
          .prepare("UPDATE demo_tours SET channel = ?, chat_id = ? WHERE id = 1")
          .run(channel, chatId);
        moveTo(database, 1, before.counted);
        return { outcome: "moved" as const, tour: current(database) };
      }),

    observe: (event) =>
      atOnce((database) => {
        const tour = readTour(database);
        if (tour === undefined) {
          return undefined;
        }
        const verdict = judgeTourEvent(tour, event);
        if (verdict === "await") {
          if (!tour.awaited.includes(event.message)) {
            database
              .prepare("UPDATE demo_tours SET awaited = ? WHERE id = 1")
              .run(JSON.stringify([...tour.awaited, event.message]));
          }
          return undefined;
        }
        if (verdict === "ignore") {
          return undefined;
        }
        moveTo(database, tour.step + 1, [...tour.counted, event.message]);
        return current(database);
      }),

    requestSkip: (workspace, message) =>
      atOnce((database) => {
        const tour = readTour(database);
        if (
          tour === undefined ||
          !tour.posted ||
          !isSameChat(tour.workspace, workspace) ||
          tour.awaited.includes(message) ||
          tour.counted.includes(message)
        ) {
          return;
        }
        database
          .prepare("UPDATE demo_tours SET awaited = ? WHERE id = 1")
          .run(JSON.stringify([...tour.awaited, message]));
      }),

    skip: (workspace, message) =>
      atOnce((database) => {
        const tour = readTour(database);
        if (
          tour === undefined ||
          !isSameChat(tour.workspace, workspace) ||
          tour.step >= lastTourStep ||
          (message !== undefined && !tour.awaited.includes(message))
        ) {
          return undefined;
        }
        moveTo(
          database,
          tour.step + 1,
          message === undefined ? tour.counted : [...tour.counted, message],
        );
        return current(database);
      }),

    end: (only) =>
      withDatabase((database) => {
        const result =
          only === undefined
            ? database.prepare("DELETE FROM demo_tours WHERE id = 1").run()
            : database
                .prepare(`DELETE FROM demo_tours WHERE ${whereSent}`)
                .run(only.workspace.channel, only.workspace.chatId, only.step);
        return Number(result.changes) > 0;
      }),

    markPosted: ({ workspace, step }) =>
      withDatabase((database) => {
        const statement =
          step >= lastTourStep
            ? `DELETE FROM demo_tours WHERE ${whereSent}`
            : `UPDATE demo_tours SET posted = 1 WHERE ${whereSent} AND posted = 0`;
        return (
          Number(
            database.prepare(statement).run(workspace.channel, workspace.chatId, step)
              .changes,
          ) > 0
        );
      }),
  };
}

/**
 * Moves the tour of a chat that the provider gave a new id. The messages it
 * waits for are named without the id of the chat, so they stay as they are.
 */
export function moveChatTour(
  database: DatabaseSync,
  channel: string,
  fromChatId: string,
  toChatId: string,
): void {
  database
    .prepare("UPDATE demo_tours SET chat_id = ? WHERE channel = ? AND chat_id = ?")
    .run(toChatId, channel, fromChatId);
}

/** The bot is gone from the chat: the tour held there is over. */
export function endChatTour(
  database: DatabaseSync,
  channel: string,
  chatId: string,
): void {
  database
    .prepare("DELETE FROM demo_tours WHERE channel = ? AND chat_id = ?")
    .run(channel, chatId);
}
