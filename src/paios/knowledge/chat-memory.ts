import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type {
  KnowledgeRecord,
  KnowledgeSearchResult,
  KnowledgeSourceType,
} from "../types.js";
import { openKnowledgeDatabase } from "./database.js";
import {
  findMessageRecordId,
  insertMessageSource,
  rowToMessageDetails,
  type MessageDetails,
  isMessageStored,
  type MessageOrigin,
  type MessageRole,
  type MessageSourceRow,
} from "./message-sources.js";
import {
  boundedListLimit,
  checksum,
  isQueryError,
  KnowledgeInputError,
  normalizeText,
  recordColumns,
  rowToListItem,
  rowToRecord,
  rowToSearchResult,
  type RecordListItem,
  type RecordListRow,
  type RecordRow,
  type SearchRow,
} from "./records.js";

/**
 * Chat memory, sealed per chat (ADR-0009 §1). Code that serves a chat reads
 * records only through `ChatMemory`. Every method requires a `ChatScope`, and
 * the scope is part of the SQL, so a record of another chat is never loaded.
 */

export class MissingChatIdentityError extends Error {
  constructor() {
    super("No chat identity.");
  }
}

export interface ChatWorkspace {
  channel: string;
  chatId: string;
  threadId?: string;
}

function isPresent(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Proof of which chat a memory call is for. Made only by `ChatScope.of`. */
export class ChatScope {
  readonly #made = true;

  private constructor(
    readonly channel: string,
    readonly chatId: string,
    /** Empty when the chat is not a forum topic. */
    readonly threadId: string,
    /** Also reads records that belong to no chat: the owner's private chat. */
    readonly ownerLibrary: boolean,
  ) {
    Object.freeze(this);
  }

  static of(
    workspace: ChatWorkspace,
    options: { ownerLibrary?: boolean } = {},
  ): ChatScope {
    const given = workspace as Partial<ChatWorkspace> | undefined;
    if (
      !isPresent(given?.channel) ||
      !isPresent(given.chatId) ||
      (given.threadId !== undefined && !isPresent(given.threadId))
    ) {
      throw new MissingChatIdentityError();
    }
    return new ChatScope(
      given.channel,
      given.chatId,
      given.threadId ?? "",
      options.ownerLibrary === true,
    );
  }

  /** Refuses anything that `of` did not make, whatever the types claim. */
  static require(scope: unknown): asserts scope is ChatScope {
    if (
      typeof scope !== "object" ||
      scope === null ||
      !(#made in scope)
    ) {
      throw new MissingChatIdentityError();
    }
  }
}

export interface ChatMessageInput {
  messageId: string;
  text: string;
  sentAt: string;
  authorId?: string;
  authorName?: string;
  /** Defaults to `live`. */
  origin?: MessageOrigin;
  /** Defaults to `statement`. A `request` is stored but never retrieved. */
  role?: MessageRole;
}

/** A record as a chat sees it; `message` is null for the owner library. */
export interface ChatRecord extends KnowledgeRecord {
  message: MessageDetails | null;
}

export interface SaveResult {
  status: "saved" | "duplicate";
  record: ChatRecord;
}

/** A message of an exported history; its id is only compared with other imports. */
export type ImportedMessage = Omit<ChatMessageInput, "origin" | "role">;

export interface ImportResult {
  imported: number;
  /** Messages the chat holds already. */
  skipped: number;
}

/** The types that hold a person's own words; a document may be anybody's. */
export const ownWordTypes = ["note", "message", "audio"] as const;

export interface ChatListItem extends RecordListItem {
  /** When it was said, or captured when it is no message. */
  sentAt: string;
}

export interface ChatListFilter {
  sourceTypes?: KnowledgeSourceType[];
  /** Leaves out what people asked the bot. */
  statementsOnly?: boolean;
  limit?: number;
}

/** From `since` up to but not including `until`; both ISO 8601, UTC. */
export interface TimeRange {
  since: string;
  until: string;
}

export interface ChatMemory {
  /** Stores a message once; the same message delivered again is a duplicate. */
  save(scope: ChatScope, input: ChatMessageInput): SaveResult;
  /**
   * Stores messages of an exported history, all or none. Skips a message that
   * was imported before, and one the chat holds with the same author, time, and
   * text: an export rarely numbers messages the way the bot heard them.
   */
  importMessages(
    scope: ChatScope,
    inputs: readonly ImportedMessage[],
  ): ImportResult;
  /**
   * Replaces the text of a stored written message. False when there is none in
   * this chat, when the new text is empty, or when the record came from a file:
   * the text of a file or a recording is not the message's to change.
   */
  edit(
    scope: ChatScope,
    input: Pick<ChatMessageInput, "messageId" | "text">,
  ): boolean;
  /**
   * Corrects whether a stored message is a statement or a request, once it is
   * known. False when this chat has no such message.
   */
  setRole(scope: ChatScope, id: string, role: MessageRole): boolean;
  /** Full-text search with an FTS5 query, best match first. */
  search(scope: ChatScope, query: string): KnowledgeSearchResult[];
  /** Null both for an unknown id and for a record of another chat. */
  get(scope: ChatScope, id: string): ChatRecord | null;
  /** Ready records, newest first. */
  list(scope: ChatScope, filter?: ChatListFilter): ChatListItem[];
  /**
   * Up to `count` statements sent before a message and as many after it, the
   * nearest in time first. Empty for a record that is no message of this chat.
   */
  neighbours(scope: ChatScope, id: string, count: number): ChatRecord[];
  /** Everything put into the chat in that time, without requests, oldest first. */
  between(
    scope: ChatScope,
    range: TimeRange,
    sourceTypes?: KnowledgeSourceType[],
  ): ChatRecord[];
}

/** A memory together with the only chat its holder may read. */
export interface ScopedMemory {
  memory: ChatMemory;
  scope: ChatScope;
}

/** Requires `records` joined to `message_sources` by `scopeJoin`. */
const scopeJoin =
  "LEFT JOIN message_sources ON message_sources.record_id = records.id";

/** The messages of the chat alone; the index by time serves it. */
const messageFilter = `message_sources.channel = ?
  AND message_sources.chat_id = ? AND message_sources.thread_id = ?`;

const scopeFilter = `(
  (${messageFilter})
  OR (? = 1 AND message_sources.record_id IS NULL)
)`;

function messageParameters(scope: ChatScope): string[] {
  return [scope.channel, scope.chatId, scope.threadId];
}

function scopeParameters(scope: ChatScope): (string | number)[] {
  return [...messageParameters(scope), scope.ownerLibrary ? 1 : 0];
}

/** When a record was sent, or captured when it is no message. */
const sentTime = "COALESCE(message_sources.sent_at, records.captured_at)";
const notRequest = "AND message_sources.role IS NOT 'request'";

function sourceTypeFilter(types: KnowledgeSourceType[]): string {
  return types.length === 0
    ? ""
    : `AND records.source_type IN (${types.map(() => "?").join(", ")})`;
}

type ChatRow = RecordRow & MessageSourceRow & { record_id: string | null };

/** All of a `ChatRow`, so that no record needs a query of its own. */
const chatColumns = `${recordColumns}, message_sources.*`;

function rowToChatRecord(row: ChatRow): ChatRecord {
  return {
    ...rowToRecord(row),
    message: row.record_id === null ? null : rowToMessageDetails(row),
  };
}

function readRecord(
  database: DatabaseSync,
  scope: ChatScope,
  id: string,
): ChatRecord | null {
  const row = database
    .prepare(`
      SELECT ${chatColumns}
      FROM records ${scopeJoin}
      WHERE records.id = ? AND ${scopeFilter}
    `)
    .get(id, ...scopeParameters(scope)) as ChatRow | undefined;
  return row === undefined ? null : rowToChatRecord(row);
}

function messageDetails(
  scope: ChatScope,
  input: ChatMessageInput,
): MessageDetails {
  if (!isPresent(input.messageId)) {
    throw new KnowledgeInputError("A chat message needs a message id.");
  }
  const sentAt = new Date(input.sentAt);
  if (Number.isNaN(sentAt.getTime())) {
    throw new KnowledgeInputError("A chat message needs a valid sent time.");
  }
  return {
    channel: scope.channel,
    chatId: scope.chatId,
    ...(scope.threadId === "" ? {} : { threadId: scope.threadId }),
    messageId: input.messageId,
    authorId: input.authorId ?? null,
    authorName: input.authorName ?? null,
    sentAt: sentAt.toISOString(),
    origin: input.origin ?? "live",
    role: input.role ?? "statement",
  };
}

function requireText(input: ChatMessageInput): void {
  if (normalizeText(input.text).trim().length === 0) {
    throw new KnowledgeInputError("Message text must not be empty.");
  }
}

/** Stores a message that the chat does not hold yet; returns its record id. */
function insertMessage(
  database: DatabaseSync,
  message: MessageDetails,
  text: string,
): string {
  const id = randomUUID();
  const thread = message.threadId === undefined ? "" : `/${message.threadId}`;
  database
    .prepare(`
      INSERT INTO records (
        id, source_type, source_reference, captured_at, state,
        normalized_text, source_adapter, byte_length, checksum
      ) VALUES (?, 'message', ?, ?, 'ready', ?, ?, ?, ?)
    `)
    .run(
      id,
      `${message.channel}:${message.chatId}${thread}/${message.messageId}`,
      new Date().toISOString(),
      normalizeText(text),
      `${message.channel}-message`,
      Buffer.byteLength(text, "utf8"),
      checksum(text),
    );
  insertMessageSource(database, id, message);
  return id;
}

/** The configured store: chat memory in the knowledge database. */
export function createChatMemory(dataRoot: string): ChatMemory {
  function withDatabase<T>(
    scope: ChatScope,
    use: (database: DatabaseSync) => T,
  ): T {
    ChatScope.require(scope);
    const connection = openKnowledgeDatabase(dataRoot);
    try {
      return use(connection.database);
    } finally {
      connection.close();
    }
  }

  return {
    save(scope, input) {
      ChatScope.require(scope);
      const message = messageDetails(scope, input);
      requireText(input);
      return withDatabase(scope, (database) => {
        database.exec("BEGIN IMMEDIATE");
        try {
          const existingId = findMessageRecordId(database, message);
          const id = existingId ?? insertMessage(database, message, input.text);
          const record = readRecord(database, scope, id);
          if (record === null) {
            throw new Error("Saved message could not be read.");
          }
          database.exec("COMMIT");
          return {
            status: existingId === undefined ? "saved" : "duplicate",
            record,
          };
        } catch (error) {
          database.exec("ROLLBACK");
          throw error;
        }
      });
    },

    importMessages(scope, inputs) {
      ChatScope.require(scope);
      const messages = inputs.map((input) => {
        requireText(input);
        return {
          details: messageDetails(scope, { ...input, origin: "import" }),
          text: input.text,
        };
      });
      return withDatabase(scope, (database) => {
        let imported = 0;
        database.exec("BEGIN IMMEDIATE");
        try {
          for (const { details, text } of messages) {
            if (!isMessageStored(database, details, normalizeText(text))) {
              insertMessage(database, details, text);
              imported += 1;
            }
          }
          database.exec("COMMIT");
        } catch (error) {
          database.exec("ROLLBACK");
          throw error;
        }
        return { imported, skipped: messages.length - imported };
      });
    },

    edit(scope, input) {
      ChatScope.require(scope);
      const text = normalizeText(input.text);
      if (text.trim().length === 0) {
        return false;
      }
      return withDatabase(scope, (database) => {
        // The checksum stays that of the first version: for a note it
        // identifies the source file, which keeps the original words.
        const result = database
          .prepare(`
            UPDATE records SET normalized_text = ?
            WHERE source_type IN ('note', 'message') AND id = (
              SELECT record_id FROM message_sources
              WHERE channel = ? AND chat_id = ? AND thread_id = ?
                AND origin = 'live' AND message_id = ?
            )
          `)
          .run(
            text,
            scope.channel,
            scope.chatId,
            scope.threadId,
            input.messageId,
          );
        return result.changes > 0;
      });
    },

    setRole(scope, id, role) {
      return withDatabase(
        scope,
        (database) =>
          database
            .prepare(`
              UPDATE message_sources SET role = ?
              WHERE record_id = ? AND channel = ? AND chat_id = ?
                AND thread_id = ?
            `)
            .run(role, id, scope.channel, scope.chatId, scope.threadId)
            .changes > 0,
      );
    },

    search(scope, query) {
      ChatScope.require(scope);
      if (query.trim().length === 0) {
        throw new KnowledgeInputError("Search query must not be empty.");
      }
      return withDatabase(scope, (database) => {
        try {
          const rows = database
            .prepare(`
              SELECT records.id,
                     records.title,
                     records.source_type,
                     snippet(record_search, 1, '[', ']', '…', 24) AS excerpt,
                     records.source_reference,
                     records.captured_at,
                     bm25(record_search, 5.0, 1.0) AS rank
              FROM record_search
              JOIN records ON records.internal_id = record_search.rowid
              ${scopeJoin}
              WHERE record_search MATCH ? AND records.state = 'ready'
                AND ${scopeFilter}
                ${notRequest}
              ORDER BY rank ASC, records.id ASC
            `)
            .all(query, ...scopeParameters(scope)) as unknown as SearchRow[];
          return rows.map(rowToSearchResult);
        } catch (error) {
          if (isQueryError(error)) {
            throw new KnowledgeInputError("Invalid search query.");
          }
          throw error;
        }
      });
    },

    get(scope, id) {
      return withDatabase(scope, (database) => readRecord(database, scope, id));
    },

    list(scope, filter = {}) {
      return withDatabase(scope, (database) => {
        const types = filter.sourceTypes ?? [];
        const rows = database
          .prepare(`
            SELECT records.id, records.source_type, records.title,
                   records.captured_at, records.source_reference, records.state,
                   ${sentTime} AS sent_at
            FROM records ${scopeJoin}
            WHERE records.state = 'ready' AND ${scopeFilter} ${sourceTypeFilter(types)}
              ${filter.statementsOnly === true ? notRequest : ""}
            ORDER BY ${sentTime} DESC,
                     records.internal_id DESC
            LIMIT ?
          `)
          .all(
            ...scopeParameters(scope),
            ...types,
            boundedListLimit(filter.limit),
          ) as unknown as (RecordListRow & { sent_at: string })[];
        return rows.map((row) => ({
          ...rowToListItem(row),
          sentAt: row.sent_at,
        }));
      });
    },

    neighbours(scope, id, count) {
      return withDatabase(scope, (database) => {
        const origin = database
          .prepare(`
            SELECT message_sources.sent_at, records.internal_id
            FROM records ${scopeJoin}
            WHERE records.id = ? AND ${messageFilter}
          `)
          .get(id, ...messageParameters(scope)) as
          | { sent_at: string; internal_id: number }
          | undefined;
        if (origin === undefined) {
          return [];
        }
        const side = (comparison: "<" | ">", order: "ASC" | "DESC"): ChatRow[] =>
          database
            .prepare(`
              SELECT ${chatColumns}
              FROM records ${scopeJoin}
              WHERE records.state = 'ready' AND ${messageFilter}
                ${notRequest}
                AND (message_sources.sent_at, records.internal_id) ${comparison} (?, ?)
              ORDER BY message_sources.sent_at ${order}, records.internal_id ${order}
              LIMIT ?
            `)
            .all(
              ...messageParameters(scope),
              origin.sent_at,
              origin.internal_id,
              Math.max(0, count),
            ) as unknown as ChatRow[];
        const distance = (record: ChatRecord): number =>
          Math.abs(
            Date.parse(record.message?.sentAt ?? "") -
              Date.parse(origin.sent_at),
          );
        return [...side("<", "DESC"), ...side(">", "ASC")]
          .map(rowToChatRecord)
          .sort((one, other) => distance(one) - distance(other));
      });
    },

    between(scope, range, sourceTypes = []) {
      return withDatabase(scope, (database) => {
        const rows = database
          .prepare(`
            SELECT ${chatColumns}
            FROM records ${scopeJoin}
            WHERE records.state = 'ready' AND ${scopeFilter} ${notRequest}
              ${sourceTypeFilter(sourceTypes)}
              AND ${sentTime} >= ? AND ${sentTime} < ?
            ORDER BY ${sentTime} ASC, records.internal_id ASC
          `)
          .all(
            ...scopeParameters(scope),
            ...sourceTypes,
            range.since,
            range.until,
          ) as unknown as ChatRow[];
        return rows.map(rowToChatRecord);
      });
    },
  };
}
