/**
 * Transport-neutral messaging boundary (ADR-0005).
 *
 * Core capture/ask logic depends only on these types and the MessagingProvider
 * interface. Telegram-specific types never cross into storage, search, or
 * transcription; provider identity is carried as record provenance.
 */

export type MessageKind =
  | "text"
  | "voice"
  | "audio"
  | "document"
  | "callback"
  | "unsupported";

export interface Workspace {
  channel: "telegram";
  chatId: string;
  threadId?: string;
}

export interface InboundAttachment {
  /** Opaque provider handle used to download bytes (Telegram file_id). */
  reference: string;
  /** Stable provider-side content identity (Telegram file_unique_id). */
  uniqueReference?: string;
  originalName?: string;
  claimedMimeType?: string;
  byteLength?: number;
}

/** A tapped inline button (Telegram callback_query), transport-neutral. */
export interface InboundCallback {
  /** The bounded action token carried on the button (e.g. "view:<id>"). */
  payload: string;
  /** Provider-side callback id, used to acknowledge the tap. */
  callbackId: string;
}

/** A person whom a text names in a way that carries their id. */
export interface PersonMention {
  id: string;
  /** The words of the text that name them. */
  text: string;
}

export interface InboundMessage {
  provider: "telegram";
  messageId: string;
  workspace: Workspace;
  /** `shared` is every chat with more than one person in it. */
  chatType: "private" | "shared";
  senderId: string;
  /** For display only: anyone can choose any name. */
  senderName?: string;
  kind: MessageKind;
  /** The text as written, or the caption of an attachment. */
  text?: string;
  /**
   * The message is for the bot: a private chat, a mention, a reply to the bot,
   * a command that names it, or a tapped button. Nothing else gets a reply.
   */
  addressed: boolean;
  /** The text without the bot's name, when the text names the bot. */
  prompt?: string;
  /** Whom the text names, the bot apart. */
  mentions?: PersonMention[];
  /** The person who wrote the message that this one replies to. */
  repliedToId?: string;
  /** A new version of a message delivered earlier. */
  edited?: boolean;
  /** Written by somebody else, or at another time, and passed on. */
  forwarded?: boolean;
  attachment?: InboundAttachment;
  callback?: InboundCallback;
  timestamp: string;
  /** Provider delivery cursor; acknowledged once stored or spooled. */
  cursor: string;
}

/** The bot itself joined or left a shared chat. */
export interface MembershipChange {
  kind: "membership";
  change: "added" | "removed";
  workspace: Workspace;
  /** Who made the change. */
  actorId: string;
  cursor: string;
}

/** The provider gave a chat a new id; the old one will not be used again. */
export interface ChatMigration {
  kind: "migration";
  workspace: Workspace;
  newChatId: string;
  cursor: string;
}

export type InboundUpdate = InboundMessage | MembershipChange | ChatMigration;

/** An inline action button rendered on a reply (ADR-0008). */
export interface RecordAction {
  /** Button label shown to the user, e.g. "👁 View". */
  label: string;
  /** Bounded action token (<= 64 bytes), e.g. "view:<id>" or "sum:<id>". */
  payload: string;
}

export interface OutboundReply {
  workspace: Workspace;
  text: string;
  /** Rendered as a single-row inline keyboard when present. */
  actions?: RecordAction[];
}

/** A file with text content. Whole and in memory, as the bot made it. */
export interface TextFile {
  name: string;
  mediaType: string;
  content: string;
}

/** A picture that the chat shows by itself. */
export interface ImageFile {
  name: string;
  mediaType: "image/png";
  /** The bytes as text, as a reply waits on the disk as JSON. */
  base64: string;
}

export type ReplyFile = TextFile | ImageFile;

export interface OutboundFile {
  workspace: Workspace;
  file: ReplyFile;
}

/** A call to the provider that it refused or could not serve. */
export class DeliveryError extends Error {
  /** False when the same call will be refused again. */
  readonly retryable: boolean;
  /** How long the provider asked to be left alone. */
  readonly retryAfterSeconds: number | undefined;

  constructor(
    message: string,
    details: { retryable: boolean; retryAfterSeconds?: number },
  ) {
    super(message);
    this.retryable = details.retryable;
    this.retryAfterSeconds = details.retryAfterSeconds;
  }
}

/** A refusal throws a DeliveryError; a lost connection throws anything. */
export interface MessagingProvider {
  /** The longest text `sendReply` takes. */
  readonly maxReplyLength: number;
  /** The sender id of the bot's own messages, where the service has one. */
  readonly botId?: string;
  /** The name by which the bot is mentioned, without the "@"; asks the service. */
  botName?(): Promise<string>;
  /** Updates not acknowledged yet, oldest first. A signal ends the waiting. */
  poll(timeoutSeconds: number, signal?: AbortSignal): Promise<InboundUpdate[]>;
  sendReply(reply: OutboundReply): Promise<void>;
  sendFile(file: OutboundFile): Promise<void>;
  downloadAttachment(attachment: InboundAttachment): Promise<Uint8Array>;
  acknowledge(cursor: string): Promise<void>;
  leaveChat(workspace: Workspace): Promise<void>;
  /** How many are in a group now, the bot included. */
  memberCount(workspace: Workspace): Promise<number>;
  /** Whether a person is in a group now. */
  isMember(workspace: Workspace, userId: string): Promise<boolean>;
  /** Acknowledge a tapped inline button so the client stops its spinner. */
  answerCallback?(callbackId: string): Promise<void>;
}

/** The supported inline-action verbs and their parsed shape. */
export interface CallbackPayload {
  action: "view" | "sum";
  recordId: string;
}

/**
 * Parse and validate an inline-button callback payload. Rejects anything that
 * is not a known verb plus a safe record id (`[A-Za-z0-9-]+`) within Telegram's
 * 64-byte callback_data limit. Untrusted input: never trust the token's shape.
 */
export function parseCallbackPayload(payload: string): CallbackPayload | null {
  if (payload.length === 0 || payload.length > 64) {
    return null;
  }
  const match = /^(view|sum):([A-Za-z0-9-]+)$/.exec(payload);
  if (match === null) {
    return null;
  }
  return { action: match[1] as CallbackPayload["action"], recordId: match[2]! };
}

/** Persists the long-poll delivery cursor so a restart resumes in order. */
export interface CursorStore {
  read(): string | null;
  write(cursor: string): void;
}

export function workspaceKey(workspace: Workspace): string {
  const base = `${workspace.channel}:${workspace.chatId}`;
  return workspace.threadId === undefined
    ? base
    : `${base}:${workspace.threadId}`;
}
