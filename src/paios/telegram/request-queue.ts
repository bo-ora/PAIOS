import type { DatabaseSync } from "node:sqlite";

import { openKnowledgeDatabase } from "../knowledge/database.js";
import type { MessageRole } from "../knowledge/message-sources.js";
import {
  workspaceKey,
  type InboundMessage,
  type RecordAction,
  type ReplyFile,
  type Workspace,
} from "./messaging.js";

/** How a text was stored before anything was done about it. */
export interface Kept {
  /** Absent when the message could not be stored. */
  recordId?: string;
  confirmation: string;
  role: MessageRole;
}

/** What is left to do once a message is safe. */
export type RequestWork =
  | { kind: "message"; message: InboundMessage; kept?: Kept }
  | { kind: "transcription"; recordId: string; workspace: Workspace }
  /** `cursor` is that of the update that brought the bot there. */
  | { kind: "leave"; workspace: Workspace; cursor: string };

export interface StoredReply {
  text: string;
  actions?: RecordAction[];
  /** Sent before the text. */
  file?: ReplyFile;
}

export interface AssistantRequestRow {
  id: string;
  work: RequestWork;
  createdAt: string;
  /** Present once worked out; only sending is left then. */
  reply?: StoredReply;
  /**
   * What came of the work that made the reply, kept with it: a reply sent
   * later says the same of its request. Absent when an older version saved
   * the reply.
   */
  outcome?: string;
  /** The file, if there is one, is the first part. */
  sentParts: number;
}

/**
 * The `assistant_requests` table. Requests of one lane are worked on one after
 * the other. Each chat is a lane, its files nobody waits for are another, so
 * that one stuck file does not silence the chat, and all transcriptions are one.
 */
export interface RequestQueue {
  /** Adding work for the same update twice keeps it once, finished or not. */
  add(work: RequestWork): void;
  /** Adds the recordings of the chats that no other work is going to transcribe. */
  addPendingTranscriptions(): void;
  /** Lanes with work waiting, the longest waiting first. */
  lanes(): string[];
  next(lane: string): AssistantRequestRow | undefined;
  /** `outcome` is what came of the work, before anything was sent. */
  saveReply(id: string, reply: StoredReply, outcome: string): void;
  saveSentParts(id: string, count: number): void;
  finish(id: string): void;
  /** Waiting requests answer in the chat's new id. */
  moveChat(workspace: Workspace, newChatId: string): void;
}

export const transcriptionLane = "transcription";

/** Telegram delivers an update again for a day; its id is kept longer. */
const keepFinishedMilliseconds = 2 * 24 * 60 * 60 * 1_000;

function idOf(work: RequestWork): string {
  switch (work.kind) {
    case "message":
      return `${work.message.provider}:${work.message.cursor}`;
    case "transcription":
      return `transcription:${work.recordId}`;
    case "leave":
      return `leave:${work.workspace.channel}:${work.cursor}`;
  }
}

/** Where the work belongs, and its reply goes. */
export function workspaceOf(work: RequestWork): Workspace {
  return work.kind === "message" ? work.message.workspace : work.workspace;
}

function laneOf(work: RequestWork): string {
  if (work.kind === "transcription") {
    return transcriptionLane;
  }
  const chat = workspaceKey(workspaceOf(work));
  return work.kind === "leave" || work.message.addressed
    ? chat
    : `${chat} files`;
}

interface Row {
  id: string;
  channel: Workspace["channel"];
  chatId: string;
  threadId: string;
  work: string;
  reply: string | null;
  sentParts: number;
  createdAt: string;
}

const selectWaiting = `
  SELECT id, channel, chat_id AS chatId, thread_id AS threadId,
         work_json AS work, reply_json AS reply, sent_parts AS sentParts,
         created_at AS createdAt
  FROM assistant_requests WHERE finished_at IS NULL
`;

/** A reply as it waits on the disk, with what came of the work. */
type SavedReply = StoredReply & { outcome?: string };

function toReply(json: string): Pick<AssistantRequestRow, "reply" | "outcome"> {
  const { outcome, ...reply } = JSON.parse(json) as SavedReply;
  return { reply, ...(typeof outcome === "string" ? { outcome } : {}) };
}

/** The columns say where the chat is now; the stored work may be older. */
function toWork(row: Row): RequestWork {
  const work = JSON.parse(row.work) as RequestWork;
  const workspace: Workspace = {
    channel: row.channel,
    chatId: row.chatId,
    ...(row.threadId === "" ? {} : { threadId: row.threadId }),
  };
  return work.kind === "message"
    ? { ...work, message: { ...work.message, workspace } }
    : { ...work, workspace };
}

export function createRequestQueue(dataRoot: string): RequestQueue {
  function withDatabase<T>(use: (database: DatabaseSync) => T): T {
    const connection = openKnowledgeDatabase(dataRoot);
    try {
      return use(connection.database);
    } finally {
      connection.close();
    }
  }

  return {
    add(work) {
      const workspace = workspaceOf(work);
      withDatabase((database) =>
        database
          .prepare(`
            INSERT INTO assistant_requests (
              id, lane, channel, chat_id, thread_id, work_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING
          `)
          .run(
            idOf(work),
            laneOf(work),
            workspace.channel,
            workspace.chatId,
            workspace.threadId ?? "",
            JSON.stringify(work),
            new Date().toISOString(),
          ),
      );
    },

    addPendingTranscriptions() {
      withDatabase((database) =>
        database
          .prepare(`
            INSERT INTO assistant_requests (
              id, lane, channel, chat_id, thread_id, work_json, created_at
            )
            SELECT 'transcription:' || records.id, ?, source.channel,
                   source.chat_id, source.thread_id,
                   json_object('kind', 'transcription', 'recordId', records.id),
                   ?
            FROM records
            JOIN message_sources AS source ON source.record_id = records.id
            WHERE records.source_type = 'audio' AND records.state = 'pending'
              AND NOT EXISTS (
                SELECT 1 FROM assistant_requests AS request
                WHERE request.finished_at IS NULL
                  AND request.channel = source.channel
                  AND request.chat_id = source.chat_id
                  -- A finished request keeps no work, which is no JSON.
                  AND CASE WHEN json_valid(request.work_json)
                    THEN json_extract(request.work_json, '$.message.messageId')
                  END = source.message_id
              )
            ORDER BY records.internal_id
            ON CONFLICT (id) DO NOTHING
          `)
          .run(transcriptionLane, new Date().toISOString()),
      );
    },

    lanes() {
      return withDatabase((database) =>
        database
          .prepare(`
            SELECT lane FROM assistant_requests WHERE finished_at IS NULL
            GROUP BY lane ORDER BY MIN(internal_id)
          `)
          .all()
          .map((row) => String(row.lane)),
      );
    },

    next(lane) {
      const row = withDatabase(
        (database) =>
          database
            .prepare(`${selectWaiting} AND lane = ? ORDER BY internal_id LIMIT 1`)
            .get(lane) as Row | undefined,
      );
      return row === undefined
        ? undefined
        : {
            id: row.id,
            work: toWork(row),
            createdAt: row.createdAt,
            sentParts: row.sentParts,
            ...(row.reply === null ? {} : toReply(row.reply)),
          };
    },

    saveReply(id, reply, outcome) {
      const saved: SavedReply = { ...reply, outcome };
      withDatabase((database) =>
        database
          .prepare("UPDATE assistant_requests SET reply_json = ? WHERE id = ?")
          .run(JSON.stringify(saved), id),
      );
    },

    saveSentParts(id, count) {
      withDatabase((database) =>
        database
          .prepare("UPDATE assistant_requests SET sent_parts = ? WHERE id = ?")
          .run(count, id),
      );
    },

    finish(id) {
      const now = Date.now();
      withDatabase((database) => {
        database
          .prepare(`
            UPDATE assistant_requests
            SET finished_at = ?, work_json = '', reply_json = NULL WHERE id = ?
          `)
          .run(new Date(now).toISOString(), id);
        database
          .prepare("DELETE FROM assistant_requests WHERE finished_at < ?")
          .run(new Date(now - keepFinishedMilliseconds).toISOString());
      });
    },

    moveChat({ channel, chatId }, newChatId) {
      withDatabase((database) => {
        const rows = database
          .prepare(`${selectWaiting} AND channel = ? AND chat_id = ?`)
          .all(channel, chatId) as unknown as Row[];
        const move = database.prepare(
          "UPDATE assistant_requests SET chat_id = ?, lane = ? WHERE id = ?",
        );
        for (const row of rows) {
          const work = toWork({ ...row, chatId: newChatId });
          move.run(newChatId, laneOf(work), row.id);
        }
      });
    },
  };
}
