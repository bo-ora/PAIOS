import type { FetchLike, FetchResponse } from "../http-fetch.js";
import type { TelegramConfig } from "./config.js";
import {
  DeliveryError,
  type CursorStore,
  type InboundAttachment,
  type InboundMessage,
  type InboundUpdate,
  type MessagingProvider,
  type PersonMention,
  type Workspace,
} from "./messaging.js";

/**
 * Telegram Bot API adapter built on the built-in fetch boundary (ADR-0005).
 *
 * The bot token appears only inside request URLs; it is never returned in data
 * or included in thrown error messages.
 */

interface RawFile {
  file_id?: string;
  file_unique_id?: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

interface RawUser {
  id?: number | string;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
}

interface RawChat {
  id?: number | string;
  type?: string;
}

interface RawEntity {
  type?: string;
  /** Counted in UTF-16 units, as string indexes are. */
  offset?: number;
  length?: number;
  user?: RawUser;
}

interface RawMessage {
  message_id?: number;
  chat?: RawChat;
  from?: RawUser;
  date?: number;
  text?: string;
  entities?: RawEntity[];
  caption?: string;
  caption_entities?: RawEntity[];
  reply_to_message?: {
    from?: RawUser;
    /** Present when a chat or a channel speaks instead of a person. */
    sender_chat?: unknown;
    forward_origin?: unknown;
    forum_topic_created?: unknown;
  };
  migrate_to_chat_id?: number | string;
  migrate_from_chat_id?: number | string;
  voice?: RawFile;
  audio?: RawFile;
  document?: RawFile;
  message_thread_id?: number;
  is_topic_message?: boolean;
  forward_origin?: unknown;
}

interface RawMember {
  status?: string;
  /** Present for a restricted member. */
  is_member?: boolean;
}

interface RawMembership {
  chat?: RawChat;
  from?: RawUser;
  old_chat_member?: RawMember;
  new_chat_member?: RawMember;
}

interface RawCallbackQuery {
  id?: string;
  from?: RawUser;
  message?: RawMessage;
  data?: string;
}

interface RawUpdate {
  update_id?: number;
  message?: RawMessage;
  edited_message?: RawMessage;
  callback_query?: RawCallbackQuery;
  my_chat_member?: RawMembership;
}

/**
 * The update kinds to deliver. Telegram remembers the last list it was given,
 * so it is sent every time. Bots are not told about deleted messages.
 */
const allowedUpdates = JSON.stringify([
  "message",
  "edited_message",
  "callback_query",
  "my_chat_member",
]);

/** The bot's own account, needed to notice that a message is meant for it. */
export interface BotIdentity {
  id: string;
  username: string;
}

/** Marks of a message that Telegram wrote, not a person. */
const serviceFields = [
  "new_chat_members",
  "left_chat_member",
  "new_chat_title",
  "new_chat_photo",
  "delete_chat_photo",
  "group_chat_created",
  "supergroup_chat_created",
  "message_auto_delete_timer_changed",
  "pinned_message",
  "forum_topic_created",
  "forum_topic_edited",
  "forum_topic_closed",
  "forum_topic_reopened",
  "general_forum_topic_hidden",
  "general_forum_topic_unhidden",
  "video_chat_scheduled",
  "video_chat_started",
  "video_chat_ended",
  "video_chat_participants_invited",
] as const;

function toAttachment(file: RawFile): InboundAttachment {
  return {
    reference: file.file_id ?? "",
    ...(file.file_unique_id === undefined
      ? {}
      : { uniqueReference: file.file_unique_id }),
    ...(file.file_name === undefined ? {} : { originalName: file.file_name }),
    ...(file.mime_type === undefined
      ? {}
      : { claimedMimeType: file.mime_type }),
    ...(file.file_size === undefined ? {} : { byteLength: file.file_size }),
  };
}

function workspaceOf(chatId: string, message: RawMessage): Workspace {
  return {
    channel: "telegram",
    chatId,
    ...(message.is_topic_message === true &&
    message.message_thread_id !== undefined
      ? { threadId: String(message.message_thread_id) }
      : {}),
  };
}

/** A chat of an unknown type counts as shared: there the bot stays silent. */
function chatTypeOf(chat: RawChat): InboundMessage["chatType"] {
  return chat.type === "private" ? "private" : "shared";
}

/**
 * Whether a stored chat is a Telegram group. Telegram gives groups,
 * supergroups and channels negative ids; a private chat has the id of the
 * person. Only this adapter knows that: others ask here.
 */
export function isTelegramGroup<
  Chat extends { channel: string; chatId: string },
>(chat: Chat): chat is Chat & { channel: "telegram" } {
  return chat.channel === "telegram" && /^-\d+$/.test(chat.chatId);
}

/** The part of a text that names the bot, or null when nothing does. */
function namingSpan(
  text: string,
  entity: RawEntity,
  bot: BotIdentity,
): { start: number; end: number } | null {
  const start = entity.offset ?? 0;
  const end = start + (entity.length ?? 0);
  const covered = text.slice(start, end).toLowerCase();
  const name = `@${bot.username.toLowerCase()}`;
  if (entity.type === "mention" && covered === name) {
    return { start, end };
  }
  if (entity.type === "text_mention" && String(entity.user?.id) === bot.id) {
    return { start, end };
  }
  if (entity.type === "bot_command" && covered.endsWith(name)) {
    return { start: end - name.length, end };
  }
  return null;
}

/** The text without the bot's names, or undefined when it has none. */
function promptOf(
  text: string,
  entities: RawEntity[],
  bot: BotIdentity,
): string | undefined {
  const spans = entities
    .map((entity) => namingSpan(text, entity, bot))
    .filter((span) => span !== null)
    .sort((left, right) => right.start - left.start);
  if (spans.length === 0) {
    return undefined;
  }
  let prompt = text;
  for (const { start, end } of spans) {
    prompt = `${prompt.slice(0, start)}${prompt.slice(end)}`;
  }
  return prompt.replace(/[ \t]{2,}/g, " ").trim();
}

function repliedMessage({
  reply_to_message: target,
}: RawMessage): RawMessage["reply_to_message"] {
  // The first message of a forum topic "replies" to the topic's creation.
  return target?.forum_topic_created === undefined ? target : undefined;
}

function isReplyToBot(message: RawMessage, bot: BotIdentity): boolean {
  const from = repliedMessage(message)?.from;
  return from?.id !== undefined && String(from.id) === bot.id;
}

/** Undefined when a bot or a chat wrote it, or when the words are another's. */
function repliedPersonId(message: RawMessage): string | undefined {
  const target = repliedMessage(message);
  return target?.from?.id === undefined ||
    target.from.is_bot === true ||
    target.sender_chat !== undefined ||
    target.forward_origin !== undefined
    ? undefined
    : String(target.from.id);
}

/** An `@name` is not among them: Telegram does not tell whose it is. */
function mentionsIn(
  text: string,
  entities: RawEntity[],
  bot: BotIdentity | undefined,
): PersonMention[] {
  return entities.flatMap(({ type, offset = 0, length = 0, user }) =>
    type !== "text_mention" ||
    user?.id === undefined ||
    user.is_bot === true ||
    String(user.id) === bot?.id
      ? []
      : [{ id: String(user.id), text: text.slice(offset, offset + length) }],
  );
}

function nameOf(user: RawUser | undefined): string | undefined {
  const name = [user?.first_name, user?.last_name]
    .filter((part) => part !== undefined)
    .join(" ")
    .trim();
  return name.length === 0 ? undefined : name;
}

/**
 * One raw update as the core sees it, or null for one that means nothing to
 * it. `allowed`, when given, drops messages and taps of every other chat.
 * Without `bot` no message of a shared chat counts as addressed.
 */
export function normalizeUpdate(
  update: unknown,
  allowed?: ReadonlySet<string>,
  bot?: BotIdentity,
): InboundUpdate | null {
  if (typeof update !== "object" || update === null) {
    return null;
  }
  const raw = update as RawUpdate;
  if (typeof raw.update_id !== "number") {
    return null;
  }
  const cursor = String(raw.update_id);
  if (raw.callback_query !== undefined) {
    return normalizeCallbackQuery(cursor, raw.callback_query, allowed);
  }
  if (raw.my_chat_member !== undefined) {
    return normalizeMembership(cursor, raw.my_chat_member);
  }
  const message = raw.message ?? raw.edited_message;
  if (message?.chat?.id === undefined) {
    return null;
  }
  const chatId = String(message.chat.id);
  // Telegram announces an upgrade in both chats; either notice is enough.
  if (message.migrate_to_chat_id !== undefined) {
    return {
      kind: "migration",
      workspace: { channel: "telegram", chatId },
      newChatId: String(message.migrate_to_chat_id),
      cursor,
    };
  }
  if (message.migrate_from_chat_id !== undefined) {
    return {
      kind: "migration",
      workspace: {
        channel: "telegram",
        chatId: String(message.migrate_from_chat_id),
      },
      newChatId: chatId,
      cursor,
    };
  }
  if (
    (allowed !== undefined && !allowed.has(chatId)) ||
    serviceFields.some((field) => field in message)
  ) {
    return null;
  }
  const chatType = chatTypeOf(message.chat);
  const text = message.text ?? message.caption;
  const entities =
    (message.text === undefined
      ? message.caption_entities
      : message.entities) ?? [];
  const prompt =
    bot === undefined || text === undefined
      ? undefined
      : promptOf(text, entities, bot);
  const mentions = mentionsIn(text ?? "", entities, bot);
  const repliedToId = repliedPersonId(message);
  const senderName = nameOf(message.from);
  const base = {
    provider: "telegram" as const,
    messageId: String(message.message_id ?? raw.update_id),
    workspace: workspaceOf(chatId, message),
    chatType,
    senderId: message.from?.id === undefined ? chatId : String(message.from.id),
    ...(senderName === undefined ? {} : { senderName }),
    ...(text === undefined ? {} : { text }),
    addressed:
      chatType === "private" ||
      prompt !== undefined ||
      (bot !== undefined && isReplyToBot(message, bot)),
    ...(prompt === undefined ? {} : { prompt }),
    ...(mentions.length === 0 ? {} : { mentions }),
    ...(repliedToId === undefined ? {} : { repliedToId }),
    ...(raw.edited_message === undefined ? {} : { edited: true }),
    ...(message.forward_origin === undefined ? {} : { forwarded: true }),
    timestamp:
      message.date === undefined
        ? new Date(0).toISOString()
        : new Date(message.date * 1000).toISOString(),
    cursor,
  };

  if (message.voice !== undefined) {
    return { ...base, kind: "voice", attachment: toAttachment(message.voice) };
  }
  if (message.audio !== undefined) {
    return { ...base, kind: "audio", attachment: toAttachment(message.audio) };
  }
  if (message.document !== undefined) {
    return {
      ...base,
      kind: "document",
      attachment: toAttachment(message.document),
    };
  }
  return { ...base, kind: text === undefined ? "unsupported" : "text" };
}

function normalizeCallbackQuery(
  cursor: string,
  query: RawCallbackQuery,
  allowed: ReadonlySet<string> | undefined,
): InboundMessage | null {
  const message = query.message;
  if (message?.chat?.id === undefined || query.id === undefined) {
    return null;
  }
  const chatId = String(message.chat.id);
  const senderId = query.from?.id === undefined ? chatId : String(query.from.id);
  // Enforce the allowlist on both the chat and the tapping user.
  if (
    allowed !== undefined &&
    (!allowed.has(chatId) || !allowed.has(senderId))
  ) {
    return null;
  }
  return {
    provider: "telegram",
    messageId: String(message.message_id ?? cursor),
    workspace: workspaceOf(chatId, message),
    chatType: chatTypeOf(message.chat),
    senderId,
    kind: "callback",
    addressed: true,
    callback: { payload: query.data ?? "", callbackId: query.id },
    timestamp: new Date(0).toISOString(),
    cursor,
  };
}

function isPresent(member: RawMember | undefined): boolean {
  switch (member?.status) {
    case "creator":
    case "administrator":
    case "member":
      return true;
    case "restricted":
      return member.is_member === true;
    default:
      return false;
  }
}

/** Null for a private chat, which nobody is added to, and for a new role. */
function normalizeMembership(
  cursor: string,
  change: RawMembership,
): InboundUpdate | null {
  const { chat, from } = change;
  if (
    chat?.id === undefined ||
    from?.id === undefined ||
    chatTypeOf(chat) === "private"
  ) {
    return null;
  }
  const isIn = isPresent(change.new_chat_member);
  if (isIn === isPresent(change.old_chat_member)) {
    return null;
  }
  return {
    kind: "membership",
    change: isIn ? "added" : "removed",
    workspace: { channel: "telegram", chatId: String(chat.id) },
    actorId: String(from.id),
    cursor,
  };
}

/** Whether reading this update takes knowing who the bot is. */
function isFromSharedChat(update: unknown): boolean {
  const raw = update as RawUpdate | null;
  const chat = (raw?.message ?? raw?.edited_message)?.chat;
  return chat !== undefined && chatTypeOf(chat) === "shared";
}

function extractIdentity(payload: unknown): BotIdentity | null {
  const result = (
    payload as {
      result?: { id?: unknown; username?: unknown };
    } | null
  )?.result;
  return typeof result?.id === "number" && typeof result.username === "string"
    ? { id: String(result.id), username: result.username }
    : null;
}

function extractResultArray(payload: unknown): unknown[] {
  if (typeof payload === "object" && payload !== null) {
    const result = (payload as { result?: unknown }).result;
    if (Array.isArray(result)) {
      return result;
    }
  }
  return [];
}

function extractFilePath(payload: unknown): string | null {
  if (typeof payload === "object" && payload !== null) {
    const result = (payload as { result?: { file_path?: unknown } }).result;
    if (typeof result?.file_path === "string") {
      return result.file_path;
    }
  }
  return null;
}

/** Statuses of a call that may succeed later; 409 is another poller at work. */
function isTemporary(status: number): boolean {
  return status === 409 || status === 429 || status >= 500;
}

/** What went wrong, with the pause Telegram asks for when it names one. */
async function failureOf(
  action: string,
  response: FetchResponse,
): Promise<DeliveryError> {
  const body = (await response.json().catch(() => null)) as {
    parameters?: { retry_after?: unknown };
  } | null;
  const retryAfter = body?.parameters?.retry_after;
  return new DeliveryError(
    `Telegram ${action} failed with status ${response.status}.`,
    {
      retryable: isTemporary(response.status),
      ...(typeof retryAfter === "number"
        ? { retryAfterSeconds: retryAfter }
        : {}),
    },
  );
}

/** Telegram counts UTF-16 units, as string lengths are counted. */
const maxMessageLength = 4_096;

export interface TelegramProviderOptions {
  /**
   * With `allowedChatIds` only those chats are heard at all. Leave it out when
   * the chat registry decides.
   */
  config: Pick<TelegramConfig, "botToken"> &
    Partial<Pick<TelegramConfig, "allowedChatIds">>;
  cursorStore: CursorStore;
  fetch: FetchLike;
  apiBase?: string;
}

const defaultApiBase = "https://api.telegram.org";

export function createTelegramProvider(
  options: TelegramProviderOptions,
): MessagingProvider {
  const apiBase = options.apiBase ?? defaultApiBase;
  const token = options.config.botToken;
  const method = (name: string): string => `${apiBase}/bot${token}/${name}`;

  let identity: BotIdentity | undefined;

  /** Throws rather than guess: a missed mention would stay unanswered. */
  async function botIdentity(): Promise<BotIdentity> {
    if (identity === undefined) {
      const response = await options.fetch(method("getMe"));
      if (!response.ok) {
        throw await failureOf("getMe", response);
      }
      const extracted = extractIdentity(await response.json());
      if (extracted === null) {
        throw new Error("Telegram getMe returned no bot identity.");
      }
      identity = extracted;
    }
    return identity;
  }

  function moveCursorPast(cursor: string): void {
    const next = Number.parseInt(cursor, 10);
    if (Number.isFinite(next)) {
      options.cursorStore.write(String(next + 1));
    }
  }

  async function post(
    name: string,
    body: object | FormData,
  ): Promise<FetchResponse> {
    const response = await options.fetch(method(name), {
      method: "POST",
      // `fetch` names the boundary of a form in the header by itself.
      ...(body instanceof FormData
        ? { body }
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    });
    if (!response.ok) {
      throw await failureOf(name, response);
    }
    return response;
  }

  /** The result as it came, unchecked. */
  async function lookUp(name: string, body: object): Promise<unknown> {
    const answer = await (await post(name, body)).json();
    return (answer as { result?: unknown } | null)?.result;
  }

  return {
    maxReplyLength: maxMessageLength,
    // A bot token is the bot's user id, a colon, and the secret.
    botId: token.split(":", 1)[0] ?? "",

    botName: async () => (await botIdentity()).username,

    async poll(timeoutSeconds, signal): Promise<InboundUpdate[]> {
      const offset = options.cursorStore.read();
      const params = new URLSearchParams();
      if (offset !== null) {
        params.set("offset", offset);
      }
      params.set("timeout", String(timeoutSeconds));
      params.set("allowed_updates", allowedUpdates);
      const response = await options.fetch(
        `${method("getUpdates")}?${params.toString()}`,
        signal === undefined ? undefined : { signal },
      );
      if (!response.ok) {
        throw await failureOf("getUpdates", response);
      }
      const updates = extractResultArray(await response.json());
      const bot = updates.some(isFromSharedChat)
        ? await botIdentity()
        : undefined;
      const normalized = updates
        .map((update) =>
          normalizeUpdate(update, options.config.allowedChatIds, bot),
        )
        .filter((update) => update !== null);
      // Nobody acknowledges a dropped update. One with others in its batch is
      // passed when they are; a batch of nothing else is passed here.
      const last = updates.at(-1) as RawUpdate | undefined;
      if (normalized.length === 0 && last?.update_id !== undefined) {
        moveCursorPast(String(last.update_id));
      }
      return normalized;
    },

    acknowledge(cursor: string): Promise<void> {
      moveCursorPast(cursor);
      return Promise.resolve();
    },

    async leaveChat(workspace): Promise<void> {
      await post("leaveChat", { chat_id: workspace.chatId });
    },

    async memberCount(workspace): Promise<number> {
      const count = await lookUp("getChatMemberCount", {
        chat_id: workspace.chatId,
      });
      if (typeof count !== "number") {
        throw new Error("Telegram told no member count.");
      }
      return count;
    },

    async isMember(workspace, userId): Promise<boolean> {
      const member = await lookUp("getChatMember", {
        chat_id: workspace.chatId,
        user_id: Number(userId),
      });
      return isPresent(member as RawMember | undefined);
    },

    async sendFile({ workspace, file }): Promise<void> {
      const form = new FormData();
      form.set("chat_id", workspace.chatId);
      if (workspace.threadId !== undefined) {
        form.set("message_thread_id", workspace.threadId);
      }
      const isImage = "base64" in file;
      const content = isImage ? Buffer.from(file.base64, "base64") : file.content;
      form.set(
        isImage ? "photo" : "document",
        new Blob([content], { type: file.mediaType }),
        file.name,
      );
      await post(isImage ? "sendPhoto" : "sendDocument", form);
    },

    async sendReply(reply): Promise<void> {
      await post("sendMessage", {
        chat_id: reply.workspace.chatId,
        text: reply.text,
        ...(reply.workspace.threadId === undefined
          ? {}
          : { message_thread_id: Number(reply.workspace.threadId) }),
        ...(reply.actions === undefined || reply.actions.length === 0
          ? {}
          : {
              reply_markup: {
                inline_keyboard: [
                  reply.actions.map((action) => ({
                    text: action.label,
                    callback_data: action.payload,
                  })),
                ],
              },
            }),
      });
    },

    async answerCallback(callbackId: string): Promise<void> {
      await post("answerCallbackQuery", { callback_query_id: callbackId });
    },

    async downloadAttachment(attachment): Promise<Uint8Array> {
      const fileResponse = await options.fetch(
        `${method("getFile")}?file_id=${encodeURIComponent(attachment.reference)}`,
      );
      if (!fileResponse.ok) {
        throw await failureOf("getFile", fileResponse);
      }
      const filePath = extractFilePath(await fileResponse.json());
      if (filePath === null) {
        throw new Error("Telegram getFile returned no file path.");
      }
      const download = await options.fetch(
        `${apiBase}/file/bot${token}/${filePath}`,
      );
      if (!download.ok) {
        throw await failureOf("file download", download);
      }
      return new Uint8Array(await download.arrayBuffer());
    },
  };
}
