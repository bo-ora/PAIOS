import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { openKnowledgeDatabase } from "../knowledge/database.js";
import type { Workspace } from "../telegram/messaging.js";

/** Reminders on the disk (ADR-0009 §7); a restart loses none. */

export interface NewReminder {
  /** Names the message that asks for it: one message sets one reminder. */
  source: string;
  workspace: Workspace;
  authorId: string;
  text: string;
  /** In UTC. */
  dueAt: string;
  /** The zone the time was given in. */
  timeZone: string;
}

export interface Reminder {
  id: string;
  workspace: Workspace;
  text: string;
  dueAt: string;
  timeZone: string;
}

export interface ReminderStore {
  /** Returns the reminder that the same message has set before, if it has. */
  add(reminder: NewReminder): Reminder;
  /** The reminder a message has set, whatever became of it. */
  bySource(channel: string, source: string): Reminder | undefined;
  /** Those still to come in one chat, or in one topic of it, by time. */
  scheduled(workspace: Workspace): Reminder[];
  /** Those of every chat that are due; only the scheduler asks for them. */
  due(now: Date): Reminder[];
  isScheduled(id: string): boolean;
  /** Cancels those that are still scheduled; `source` is the asking message. */
  cancel(ids: readonly string[], source: string): void;
  cancelledBy(channel: string, source: string): Reminder[];
  settle(id: string, state: "delivered" | "undeliverable", now: Date): void;
}

interface Row {
  id: string;
  channel: "telegram";
  chatId: string;
  threadId: string;
  text: string;
  dueAt: string;
  timeZone: string;
}

const select = `
  SELECT id, channel, chat_id AS chatId, thread_id AS threadId, text,
    due_at AS dueAt, time_zone AS timeZone
  FROM reminders
`;

function toReminder({ channel, chatId, threadId, ...rest }: Row): Reminder {
  return {
    ...rest,
    workspace: {
      channel,
      chatId,
      ...(threadId === "" ? {} : { threadId }),
    },
  };
}

export function createReminderStore(dataRoot: string): ReminderStore {
  function withDatabase<T>(use: (database: DatabaseSync) => T): T {
    const connection = openKnowledgeDatabase(dataRoot);
    try {
      return use(connection.database);
    } finally {
      connection.close();
    }
  }

  function read(condition: string, ...values: string[]): Reminder[] {
    return withDatabase((database) => {
      const rows = database
        .prepare(`${select} WHERE ${condition} ORDER BY due_at, internal_id`)
        .all(...values) as unknown as Row[];
      return rows.map(toReminder);
    });
  }

  const bySource = (channel: string, source: string): Reminder | undefined =>
    read("channel = ? AND source_id = ?", channel, source)[0];

  return {
    bySource,

    add({ source, workspace, authorId, text, dueAt, timeZone }) {
      const { channel, chatId, threadId = "" } = workspace;
      withDatabase((database) =>
        database
          .prepare(`
            INSERT INTO reminders (
              id, channel, chat_id, thread_id, source_id, author_id, text,
              due_at, time_zone, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (channel, source_id) DO NOTHING
          `)
          .run(
            randomUUID(),
            channel,
            chatId,
            threadId,
            source,
            authorId,
            text,
            new Date(dueAt).toISOString(),
            timeZone,
            new Date().toISOString(),
          ),
      );
      const reminder = bySource(channel, source);
      if (reminder === undefined) {
        throw new Error("The reminder was not stored.");
      }
      return reminder;
    },

    scheduled: ({ channel, chatId, threadId = "" }) =>
      read(
        "state = 'scheduled' AND channel = ? AND chat_id = ? AND thread_id = ?",
        channel,
        chatId,
        threadId,
      ),

    due: (now) => read("state = 'scheduled' AND due_at <= ?", now.toISOString()),

    isScheduled: (id) => read("state = 'scheduled' AND id = ?", id).length > 0,

    cancel(ids, source) {
      withDatabase((database) => {
        const cancel = database.prepare(`
          UPDATE reminders
          SET state = 'cancelled', cancelled_by = ?, settled_at = ?
          WHERE id = ? AND state = 'scheduled'
        `);
        for (const id of ids) {
          cancel.run(source, new Date().toISOString(), id);
        }
      });
    },

    cancelledBy: (channel, source) =>
      read("channel = ? AND cancelled_by = ?", channel, source),

    settle(id, state, now) {
      withDatabase((database) =>
        database
          .prepare(
            "UPDATE reminders SET state = ?, settled_at = ? WHERE id = ? AND state = 'scheduled'",
          )
          .run(state, now.toISOString(), id),
      );
    },
  };
}

/** Moves the reminders of a chat that the provider gave a new id. */
export function moveChatReminders(
  database: DatabaseSync,
  channel: string,
  fromChatId: string,
  toChatId: string,
): void {
  database
    .prepare("UPDATE reminders SET chat_id = ? WHERE channel = ? AND chat_id = ?")
    .run(toChatId, channel, fromChatId);
}

/** The bot is gone from the chat: nothing is left to deliver there. */
export function cancelChatReminders(
  database: DatabaseSync,
  channel: string,
  chatId: string,
): void {
  database
    .prepare(`
      UPDATE reminders SET state = 'cancelled', settled_at = ?
      WHERE channel = ? AND chat_id = ? AND state = 'scheduled'
    `)
    .run(new Date().toISOString(), channel, chatId);
}
