import type { DatabaseSync } from "node:sqlite";

import { openKnowledgeDatabase } from "../knowledge/database.js";
import { moveChatMessages } from "../knowledge/message-sources.js";
import { Grant } from "../people/people.js";
import { isMainModel, type MainModel } from "../synthesis/select.js";
import {
  cancelChatReminders,
  moveChatReminders,
} from "../scheduler/reminders.js";
import type { Workspace } from "./messaging.js";

/**
 * Which chats the bot listens to (ADR-0009 §4). A chat is active while the
 * settings list it, or from the moment the owner puts the bot there until the
 * bot is removed. The listed ids are never written down, so taking one off the
 * list takes effect at the next start. Topics follow their chat. The registry
 * also keeps the model that the owner chose for a chat (§6).
 */
export interface ChatRegistry {
  isActive(workspace: Workspace): boolean;
  activate(workspace: Workspace): void;
  /**
   * Forgets the owner's activation and choice of a model, and cancels the
   * reminders of the chat; a listed chat stays active.
   */
  deactivate(workspace: Workspace): void;
  /** Moves an active chat, its memory, and its reminders to a new id, all or none. */
  migrate(workspace: Workspace, newChatId: string): void;
  /** The model the owner chose for the chat, if any. */
  modelOf(workspace: Workspace): MainModel | undefined;
  chooseModel(
    grant: Grant<"manage permissions">,
    workspace: Workspace,
    model: MainModel,
  ): void;
}

const insertChat = `
  INSERT INTO chats (channel, chat_id, activated_at) VALUES (?, ?, ?)
  ON CONFLICT DO NOTHING
`;
const deleteChat = "DELETE FROM chats WHERE channel = ? AND chat_id = ?";
const deleteModel = "DELETE FROM chat_models WHERE channel = ? AND chat_id = ?";

export function createChatRegistry(
  dataRoot: string,
  listedChatIds: ReadonlySet<string> = new Set(),
): ChatRegistry {
  function withDatabase<T>(use: (database: DatabaseSync) => T): T {
    const connection = openKnowledgeDatabase(dataRoot);
    try {
      return use(connection.database);
    } finally {
      connection.close();
    }
  }

  function isActive({ channel, chatId }: Workspace): boolean {
    return (
      listedChatIds.has(chatId) ||
      withDatabase(
        (database) =>
          database
            .prepare("SELECT 1 FROM chats WHERE channel = ? AND chat_id = ?")
            .get(channel, chatId) !== undefined,
      )
    );
  }

  return {
    isActive,

    activate({ channel, chatId }) {
      withDatabase((database) =>
        database.prepare(insertChat).run(channel, chatId, new Date().toISOString()),
      );
    },

    deactivate({ channel, chatId }) {
      withDatabase((database) => {
        // First, so that a failure leaves the rest for the next try.
        cancelChatReminders(database, channel, chatId);
        database.prepare(deleteModel).run(channel, chatId);
        database.prepare(deleteChat).run(channel, chatId);
      });
    },

    migrate(workspace, newChatId) {
      if (!isActive(workspace)) {
        return;
      }
      const { channel, chatId } = workspace;
      withDatabase((database) => {
        database.exec("BEGIN IMMEDIATE");
        try {
          database
            .prepare(insertChat)
            .run(channel, newChatId, new Date().toISOString());
          database.prepare(deleteChat).run(channel, chatId);
          database
            .prepare(
              "UPDATE OR REPLACE chat_models SET chat_id = ? WHERE channel = ? AND chat_id = ?",
            )
            .run(newChatId, channel, chatId);
          moveChatMessages(database, channel, chatId, newChatId);
          moveChatReminders(database, channel, chatId, newChatId);
          database.exec("COMMIT");
        } catch (error) {
          database.exec("ROLLBACK");
          throw error;
        }
      });
    },

    modelOf({ channel, chatId }) {
      const row = withDatabase((database) =>
        database
          .prepare("SELECT model FROM chat_models WHERE channel = ? AND chat_id = ?")
          .get(channel, chatId),
      ) as { model: string } | undefined;
      if (row === undefined) {
        return undefined;
      }
      // Written by another version: not a reason to send the chat to a cloud.
      return isMainModel(row.model) ? row.model : "local";
    },

    chooseModel(grant, { channel, chatId }, model) {
      Grant.require(grant, "manage permissions");
      withDatabase((database) =>
        database
          .prepare(`
            INSERT INTO chat_models (channel, chat_id, model) VALUES (?, ?, ?)
            ON CONFLICT DO UPDATE SET model = excluded.model
          `)
          .run(channel, chatId, model),
      );
    },
  };
}
