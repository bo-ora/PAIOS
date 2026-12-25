import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import { normalizeWords } from "../actions/when.js";
import { ownWordTypes } from "../knowledge/chat-memory.js";
import { openKnowledgeDatabase } from "../knowledge/database.js";
import type { Workspace } from "../telegram/messaging.js";

/**
 * What the assistant learned about the trusted people, and which messages it
 * has read for that (ADR-0009 §9). Where an entry may be used follows from the
 * chat its message is in: one from a private chat stays in that chat.
 */

/** Of one person, over all chats. */
export const maxProfileCharacters = 1_500;
export const maxEntryCharacters = 120;

export interface ProfileEntry {
  id: string;
  text: string;
  /** The message it was learned from, and where and by whom it was said. */
  recordId: string;
  channel: string;
  chatId: string;
  /** Empty when the chat is not a forum topic. */
  threadId: string;
  authorName: string | null;
  sentAt: string;
}

/** A message to learn from, as it reads now. */
export interface ProfileNote {
  recordId: string;
  personId: string;
  workspace: Workspace;
  text: string;
}

export interface ProfileStore {
  /** What may be used about a person in this place, the oldest first. */
  read(personId: string, place: Workspace): ProfileEntry[];
  /**
   * The oldest messages nobody has learned from yet, or not since they were
   * edited. All are of one person in one place.
   */
  unread(
    personIds: readonly string[],
    sentUntil: Date,
    limit: number,
  ): ProfileNote[];
  /**
   * Marks the notes as read and keeps what they taught, in place of what they
   * taught before. When one of them has changed since, nothing changes here and
   * all stay unread. Beyond the size limit the oldest entries go, after those
   * named in `drop`.
   */
  learn(
    notes: readonly ProfileNote[],
    entries: readonly { recordId: string; text: string }[],
    drop?: readonly string[],
  ): void;
  /** Removes entries of a person; their messages teach nothing any more. */
  forget(personId: string, entryIds: readonly string[]): void;
  /** Has a message teach nothing, whatever it says. */
  exclude(recordId: string): void;
  /** Those of the messages that `exclude` was called for. */
  excluded(recordIds: readonly string[]): ReadonlySet<string>;
  /** How many characters the profile has, in all chats together. */
  sizeOf(personId: string): number;
}

const readableEntries = `
  SELECT entry.id, entry.text, entry.record_id AS recordId,
    source.channel, source.chat_id AS chatId, source.thread_id AS threadId,
    source.author_name AS authorName, source.sent_at AS sentAt
  FROM profile_entries AS entry
  JOIN message_sources AS source ON source.record_id = entry.record_id
  JOIN records AS record ON record.id = entry.record_id
  JOIN profile_readings AS reading ON reading.record_id = entry.record_id
  WHERE entry.person_id = ?
    AND source.role = 'statement'
    AND reading.text = record.normalized_text
    AND (
      source.chat_id <> entry.person_id
      OR (source.channel = ? AND source.chat_id = ?)
    )
  ORDER BY entry.internal_id
`;

const unreadNotes = `
  SELECT source.record_id AS recordId, source.author_id AS personId,
    source.channel, source.chat_id AS chatId, source.thread_id AS threadId,
    record.normalized_text AS text
  FROM message_sources AS source
  JOIN records AS record ON record.id = source.record_id
  LEFT JOIN profile_readings AS reading ON reading.record_id = record.id
  WHERE source.origin = 'live' AND source.role = 'statement'
    AND record.source_type IN (${ownWordTypes.map((type) => `'${type}'`).join(", ")})
    AND record.state = 'ready' AND source.sent_at <= ?
    AND (
      reading.record_id IS NULL
      OR (reading.closed = 0 AND reading.text <> record.normalized_text)
    )
`;

interface NoteRow {
  recordId: string;
  personId: string;
  channel: string;
  chatId: string;
  threadId: string;
  text: string;
}

function toNote(row: NoteRow): ProfileNote {
  const { recordId, personId, channel, chatId, threadId, text } = row;
  return {
    recordId,
    personId,
    workspace: {
      channel: channel as Workspace["channel"],
      chatId,
      ...(threadId === "" ? {} : { threadId }),
    },
    text,
  };
}

export function createProfileStore(dataRoot: string): ProfileStore {
  function withDatabase<T>(use: (database: DatabaseSync) => T): T {
    const connection = openKnowledgeDatabase(dataRoot);
    try {
      return use(connection.database);
    } finally {
      connection.close();
    }
  }

  /** All of it or nothing. */
  function change(use: (database: DatabaseSync) => void): void {
    withDatabase((database) => {
      database.exec("BEGIN IMMEDIATE");
      try {
        use(database);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    });
  }

  function read(
    database: DatabaseSync,
    personId: string,
    { channel, chatId }: Workspace,
  ): ProfileEntry[] {
    return database
      .prepare(readableEntries)
      .all(personId, channel, chatId) as unknown as ProfileEntry[];
  }

  function sizeOf(database: DatabaseSync, personId: string): number {
    const texts = database
      .prepare("SELECT text FROM profile_entries WHERE person_id = ?")
      .all(personId) as { text: string }[];
    return texts.reduce((sum, { text }) => sum + text.length, 0);
  }

  /** False when the message has changed, is gone, or is not to be read. */
  function isCurrent(database: DatabaseSync, note: ProfileNote): boolean {
    const row = database
      .prepare(`
        SELECT record.id FROM records AS record
        LEFT JOIN profile_readings AS reading ON reading.record_id = record.id
        WHERE record.id = ? AND record.normalized_text = ?
          AND COALESCE(reading.closed, 0) = 0
      `)
      .get(note.recordId, note.text);
    return row !== undefined;
  }

  function markRead(database: DatabaseSync, note: ProfileNote): void {
    database
      .prepare(`
        INSERT INTO profile_readings (record_id, text) VALUES (?, ?)
        ON CONFLICT (record_id) DO UPDATE SET text = excluded.text
      `)
      .run(note.recordId, note.text);
  }

  function trim(
    database: DatabaseSync,
    personId: string,
    kept: ReadonlySet<string>,
  ): void {
    const oldest = database
      .prepare(`
        SELECT id, text FROM profile_entries
        WHERE person_id = ? ORDER BY internal_id
      `)
      .all(personId) as { id: string; text: string }[];
    let size = sizeOf(database, personId);
    for (const { id, text } of oldest.filter((entry) => !kept.has(entry.id))) {
      if (size <= maxProfileCharacters) {
        return;
      }
      database.prepare("DELETE FROM profile_entries WHERE id = ?").run(id);
      size -= text.length;
    }
  }

  return {
    read: (personId, place) =>
      withDatabase((database) => read(database, personId, place)),

    sizeOf: (personId) =>
      withDatabase((database) => sizeOf(database, personId)),

    unread(personIds, sentUntil, limit) {
      const until = sentUntil.toISOString();
      const people = personIds.map(() => "?").join(", ");
      return withDatabase((database) => {
        const first = database
          .prepare(`
            ${unreadNotes} AND source.author_id IN (${people})
            ORDER BY source.sent_at, record.internal_id LIMIT 1
          `)
          .get(until, ...personIds) as NoteRow | undefined;
        if (first === undefined) {
          return [];
        }
        const rows = database
          .prepare(`
            ${unreadNotes} AND source.author_id = ? AND source.channel = ?
              AND source.chat_id = ? AND source.thread_id = ?
            ORDER BY source.sent_at, record.internal_id LIMIT ?
          `)
          .all(
            until,
            first.personId,
            first.channel,
            first.chatId,
            first.threadId,
            limit,
          ) as unknown as NoteRow[];
        return rows.map(toNote);
      });
    },

    learn(notes, entries, drop = []) {
      change((database) => {
        if (!notes.every((note) => isCurrent(database, note))) {
          return;
        }
        const added = new Set<string>();
        for (const note of notes) {
          markRead(database, note);
          const { recordId, personId, workspace } = note;
          database
            .prepare("DELETE FROM profile_entries WHERE record_id = ?")
            .run(recordId);
          for (const { text } of entries.filter(
            (entry) => entry.recordId === recordId,
          )) {
            // A private entry is used in fewer places than a shared one, so it
            // does not make the shared one superfluous.
            const isPrivate = workspace.chatId === personId;
            const isKnown = read(database, personId, workspace).some(
              (entry) =>
                (isPrivate || entry.chatId !== personId) &&
                normalizeWords(entry.text) === normalizeWords(text),
            );
            if (isKnown || text.trim() === "") {
              continue;
            }
            const id = randomUUID();
            database
              .prepare(`
                INSERT INTO profile_entries
                  (id, person_id, record_id, text, created_at)
                VALUES (?, ?, ?, ?, ?)
              `)
              .run(
                id,
                personId,
                recordId,
                text.slice(0, maxEntryCharacters),
                new Date().toISOString(),
              );
            added.add(id);
          }
        }
        for (const personId of new Set(notes.map((note) => note.personId))) {
          for (const id of drop) {
            database
              .prepare("DELETE FROM profile_entries WHERE id = ? AND person_id = ?")
              .run(id, personId);
          }
          trim(database, personId, added);
        }
      });
    },

    forget(personId, entryIds) {
      change((database) => {
        for (const id of entryIds) {
          database
            .prepare(`
              UPDATE profile_readings SET closed = 1 WHERE record_id = (
                SELECT record_id FROM profile_entries
                WHERE id = ? AND person_id = ?
              )
            `)
            .run(id, personId);
          database
            .prepare("DELETE FROM profile_entries WHERE id = ? AND person_id = ?")
            .run(id, personId);
        }
      });
    },

    excluded(recordIds) {
      return withDatabase((database) => {
        // A message closed by `forget` keeps the text that was read.
        const rows = database
          .prepare(`
            SELECT record_id AS id FROM profile_readings
            WHERE closed = 1 AND text = ''
              AND record_id IN (SELECT value FROM json_each(?))
          `)
          .all(JSON.stringify(recordIds)) as { id: string }[];
        return new Set(rows.map(({ id }) => id));
      });
    },

    exclude(recordId) {
      change((database) => {
        database
          .prepare(`
            INSERT INTO profile_readings (record_id, text, closed)
            VALUES (?, '', 1)
            ON CONFLICT (record_id) DO UPDATE SET closed = 1
          `)
          .run(recordId);
        database
          .prepare("DELETE FROM profile_entries WHERE record_id = ?")
          .run(recordId);
      });
    },
  };
}
