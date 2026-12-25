import type { FetchLike, FetchResponse } from "../../src/paios/http-fetch.js";
import { jsonResponse } from "./telegram-fakes.js";

export const fakeBot = { id: 777, username: "paios_test_bot" };
export const fakeToken = "777:test-token";

export interface FakeChat {
  id: number;
  type: "private" | "group" | "supergroup";
}

export interface FakeSender {
  id: number;
  first_name?: string;
}

export interface SentMessage {
  messageId: number;
  chatId: string;
  threadId?: string;
  text: string;
}

export interface SentDocument {
  chatId: string;
  threadId?: string;
  name: string;
  mediaType: string;
  content: string;
}

export interface SentPhoto extends Omit<SentDocument, "content"> {
  base64: string;
}

/**
 * A Bot API that keeps state behind the fetch boundary, so that the real
 * adapter runs against it. As in the real API, an update stays pending until a
 * later `getUpdates` passes an offset above it, and only the kinds named in
 * `allowed_updates` are delivered.
 */
export class FakeTelegram {
  /** Every `sendMessage`, in order. */
  readonly sent: SentMessage[] = [];
  /** The one token it answers to. */
  token = fakeToken;
  /** Every `sendDocument`, in order. */
  readonly documents: SentDocument[] = [];
  /** Every `sendPhoto`, in order. */
  readonly photos: SentPhoto[] = [];
  /** Chats the bot was told to leave. */
  readonly left: string[] = [];
  readonly answeredCallbacks: string[] = [];
  /** Method names in call order, without the token. */
  readonly methods: string[] = [];
  /** Methods that answer with a server error. */
  readonly failing = new Set<string>();
  /** Methods that answer with a refusal, which stays one however often asked. */
  readonly refusing = new Set<string>();
  /** Message times start here, in seconds; each message is a second later. */
  epoch = 1_750_000_000;
  /** Who is in a chat besides the bot, by chat id. */
  readonly members = new Map<string, string[]>();
  readonly #files = new Map<string, Uint8Array>();
  #pending: { update_id: number }[] = [];
  #nextUpdateId = 1;
  #nextMessageId = 1000;

  /** The next message is sent at this time. */
  setTime(instant: Date): void {
    this.epoch = instant.getTime() / 1000 - this.#nextMessageId;
  }

  get pendingCount(): number {
    return this.#pending.length;
  }

  /** Queues one update of the given shape and returns its id. */
  deliver(update: Record<string, unknown>): number {
    const updateId = this.#nextUpdateId++;
    this.#pending.push({ update_id: updateId, ...update });
    return updateId;
  }

  /** Queues a new message and returns its message id. */
  message(
    chat: FakeChat,
    from: FakeSender,
    content: Record<string, unknown>,
  ): number {
    const messageId = this.#nextMessageId++;
    this.deliver({
      message: {
        message_id: messageId,
        chat,
        from,
        date: this.epoch + messageId,
        ...content,
      },
    });
    return messageId;
  }

  /** Queues a message that mentions the bot before the text. */
  mention(chat: FakeChat, from: FakeSender, text: string): number {
    const name = `@${fakeBot.username}`;
    return this.message(chat, from, {
      text: `${name} ${text}`,
      entities: [{ type: "mention", offset: 0, length: name.length }],
    });
  }

  /** Queues a reply to a message that the bot sent. */
  replyToBot(chat: FakeChat, from: FakeSender, text: string): number {
    const target = this.sent
      .filter((sent) => sent.chatId === String(chat.id))
      .at(-1);
    if (target === undefined) {
      throw new Error("The bot has sent nothing to reply to.");
    }
    return this.message(chat, from, {
      text,
      reply_to_message: {
        message_id: target.messageId,
        chat,
        from: { ...fakeBot, is_bot: true },
        text: target.text,
      },
    });
  }

  /** Queues a change of the bot's own membership. */
  membership(
    chat: FakeChat,
    actor: FakeSender,
    before: string,
    after: string,
  ): number {
    return this.deliver({
      my_chat_member: {
        date: 1_750_000_000,
        chat,
        from: actor,
        old_chat_member: { user: fakeBot, status: before },
        new_chat_member: { user: fakeBot, status: after },
      },
    });
  }

  /** Makes a file downloadable and returns its file id. */
  holdFile(name: string, bytes: Uint8Array): string {
    this.#files.set(name, bytes);
    return name;
  }

  readonly fetch: FetchLike = (url, init) => {
    const { pathname, searchParams } = new URL(url);
    const filePrefix = `/file/bot${this.token}/`;
    if (pathname.startsWith(filePrefix)) {
      const bytes = this.#files.get(pathname.slice(filePrefix.length));
      return Promise.resolve(
        bytes === undefined
          ? jsonResponse({ ok: false }, { ok: false, status: 404 })
          : jsonResponse({}, { bytes }),
      );
    }
    const methodPrefix = `/bot${this.token}/`;
    if (!pathname.startsWith(methodPrefix)) {
      return Promise.resolve(
        jsonResponse({ ok: false }, { ok: false, status: 401 }),
      );
    }
    const method = pathname.slice(methodPrefix.length);
    this.methods.push(method);
    if (this.failing.has(method)) {
      return Promise.resolve(
        jsonResponse({ ok: false }, { ok: false, status: 502 }),
      );
    }
    if (this.refusing.has(method)) {
      return Promise.resolve(
        jsonResponse({ ok: false }, { ok: false, status: 403 }),
      );
    }
    if (init?.body instanceof FormData) {
      return this.#takeForm(method, init.body);
    }
    const body = JSON.parse(init?.body ?? "{}") as Record<string, unknown>;
    if (method === "sendMessage" && String(body.text).length > 4_096) {
      return Promise.resolve(
        jsonResponse({ ok: false }, { ok: false, status: 400 }),
      );
    }
    const result = this.#answer(method, searchParams, body);
    return Promise.resolve(
      result === undefined
        ? jsonResponse({ ok: false }, { ok: false, status: 404 })
        : jsonResponse({ ok: true, result }),
    );
  };

  async #takeForm(method: string, form: FormData): Promise<FetchResponse> {
    const isPhoto = method === "sendPhoto";
    const file = form.get(isPhoto ? "photo" : "document");
    const chatId = form.get("chat_id");
    if (
      !(isPhoto || method === "sendDocument") ||
      !(file instanceof File) ||
      typeof chatId !== "string"
    ) {
      return jsonResponse({ ok: false }, { ok: false, status: 400 });
    }
    const threadId = form.get("message_thread_id");
    const sent = {
      chatId,
      ...(typeof threadId === "string" ? { threadId } : {}),
      name: file.name,
      mediaType: file.type,
    };
    if (isPhoto) {
      const base64 = Buffer.from(await file.arrayBuffer()).toString("base64");
      this.photos.push({ ...sent, base64 });
    } else {
      this.documents.push({ ...sent, content: await file.text() });
    }
    const result = { message_id: this.#nextMessageId++ };
    return jsonResponse({ ok: true, result });
  }

  #answer(
    method: string,
    query: URLSearchParams,
    body: Record<string, unknown>,
  ): unknown {
    switch (method) {
      case "getMe":
        return { ...fakeBot, is_bot: true };
      case "getUpdates": {
        const offset = Number(query.get("offset") ?? 0);
        this.#pending = this.#pending.filter(
          (update) => update.update_id >= offset,
        );
        const allowed = JSON.parse(
          query.get("allowed_updates") ?? '["message"]',
        ) as string[];
        return this.#pending.filter((update) =>
          allowed.some((kind) => kind in update),
        );
      }
      case "sendMessage": {
        const message: SentMessage = {
          messageId: this.#nextMessageId++,
          chatId: String(body.chat_id),
          ...(body.message_thread_id === undefined
            ? {}
            : { threadId: String(Number(body.message_thread_id)) }),
          text: String(body.text),
        };
        this.sent.push(message);
        return { message_id: message.messageId };
      }
      case "leaveChat":
        this.left.push(String(body.chat_id));
        return true;
      case "getChatMemberCount": {
        const members = this.members.get(String(body.chat_id));
        return members === undefined ? undefined : members.length + 1;
      }
      case "getChatMember": {
        const id = String(body.user_id);
        const members = this.members.get(String(body.chat_id));
        return members === undefined
          ? undefined
          : {
              user: { id: Number(id) },
              status: members.includes(id) ? "member" : "left",
            };
      }
      case "answerCallbackQuery":
        this.answeredCallbacks.push(String(body.callback_query_id));
        return true;
      case "getFile": {
        const id = query.get("file_id") ?? "";
        return this.#files.has(id) ? { file_path: id } : undefined;
      }
      default:
        return undefined;
    }
  }
}
