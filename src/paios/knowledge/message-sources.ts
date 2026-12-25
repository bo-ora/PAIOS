import type { DatabaseSync } from "node:sqlite";

/**
 * Which chat message a record came from (ADR-0009 §1). A record with a row in
 * `message_sources` belongs to that chat; a record without one belongs to the
 * owner library.
 */

export type MessageOrigin = "live" | "import";
export type MessageRole = "statement" | "request";

/** The message behind a chat record. */
export interface MessageDetails {
  channel: string;
  chatId: string;
  threadId?: string;
  messageId: string;
  authorId: string | null;
  authorName: string | null;
  /** ISO 8601, UTC. */
  sentAt: string;
  origin: MessageOrigin;
  role: MessageRole;
}

export interface MessageSourceRow {
  channel: string;
  chat_id: string;
  /** Empty when the message belongs to no topic. */
  thread_id: string;
  message_id: string;
  author_id: string | null;
  author_name: string | null;
  sent_at: string;
  origin: MessageOrigin;
  role: MessageRole;
}

export function rowToMessageDetails(row: MessageSourceRow): MessageDetails {
  return {
    channel: row.channel,
    chatId: row.chat_id,
    ...(row.thread_id === "" ? {} : { threadId: row.thread_id }),
    messageId: row.message_id,
    authorId: row.author_id,
    authorName: row.author_name,
    sentAt: row.sent_at,
    origin: row.origin,
    role: row.role,
  };
}

export function insertMessageSource(
  database: DatabaseSync,
  recordId: string,
  message: MessageDetails,
): void {
  database
    .prepare(`
      INSERT INTO message_sources (
        record_id, channel, chat_id, thread_id, message_id, author_id,
        author_name, sent_at, origin, role
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      recordId,
      message.channel,
      message.chatId,
      message.threadId ?? "",
      message.messageId,
      message.authorId,
      message.authorName,
      message.sentAt,
      message.origin,
      message.role,
    );
}

/** The record already stored for this message, if it was delivered before. */
export function findMessageRecordId(
  database: DatabaseSync,
  message: Pick<
    MessageDetails,
    "channel" | "chatId" | "threadId" | "messageId" | "origin"
  >,
): string | undefined {
  const row = database
    .prepare(`
      SELECT record_id FROM message_sources
      WHERE channel = ? AND chat_id = ? AND thread_id = ? AND origin = ?
        AND message_id = ?
    `)
    .get(
      message.channel,
      message.chatId,
      message.threadId ?? "",
      message.origin,
      message.messageId,
    ) as { record_id: string } | undefined;
  return row?.record_id;
}

/**
 * Whether the chat holds this message, under its own id or under another one
 * with the same author, time, and text. A name tells the author only when one
 * of the two has no id: people change their names and share them.
 */
export function isMessageStored(
  database: DatabaseSync,
  message: MessageDetails,
  text: string,
): boolean {
  if (findMessageRecordId(database, message) !== undefined) {
    return true;
  }
  const twin = database
    .prepare(`
      SELECT 1 FROM message_sources
      JOIN records ON records.id = message_sources.record_id
      WHERE channel = ? AND chat_id = ? AND thread_id = ? AND sent_at = ?
        AND CASE WHEN author_id IS NULL OR ? IS NULL
          THEN author_name IS ? ELSE author_id = ? END
        AND normalized_text = ?
      LIMIT 1
    `)
    .get(
      message.channel,
      message.chatId,
      message.threadId ?? "",
      message.sentAt,
      message.authorId,
      message.authorName,
      message.authorId,
      text,
    );
  return twin !== undefined;
}

/**
 * Gives a chat's messages to the chat that replaces it. Message numbers start
 * again in the new chat, so the old ones keep the old chat id as a prefix:
 * without it a new message would look like a repeated old one.
 */
export function moveChatMessages(
  database: DatabaseSync,
  channel: string,
  fromChatId: string,
  toChatId: string,
): void {
  database
    .prepare(`
      UPDATE message_sources
      SET chat_id = ?, message_id = chat_id || '/' || message_id
      WHERE channel = ? AND chat_id = ?
    `)
    .run(toChatId, channel, fromChatId);
}
