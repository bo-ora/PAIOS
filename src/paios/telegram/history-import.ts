import type { ImportedMessage, ScopedMemory } from "../knowledge/chat-memory.js";
import { Grant } from "../people/people.js";
import { instantOf } from "../time-zone.js";
import type {
  InboundAttachment,
  InboundMessage,
  MessagingProvider,
} from "./messaging.js";
import {
  failureReason,
  isRetryable,
  withRetry,
  type RetryOptions,
} from "./retry.js";

/**
 * Takes the history of a chat from a Telegram Desktop export (`result.json`)
 * into the memory of the chat it is attached to (ADR-0009 §11).
 */

/** The Bot API hands over no larger file. */
const maxDownloadBytes = 20 * 1024 * 1024;

/** Messages stored in one transaction; other work of the assistant runs between two. */
const batchSize = 200;

const maxNameLength = 80;

const howToExport =
  "In Telegram Desktop open the chat, choose Export chat history, set the format to JSON, and attach the result.json it writes.";

export interface ImportDeps extends ScopedMemory {
  /** The clock of an export that names no zone. */
  timeZone: string;
  provider: Pick<MessagingProvider, "downloadAttachment" | "botId">;
  retry?: RetryOptions;
}

export interface ImportReply {
  text: string;
  /** Why it did not work, for the log. */
  failure?: string;
}

interface LeftOut {
  withoutText: number;
  fromBot: number;
  unreadable: number;
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether an addressed message wants its file imported. A JSON file serves
 * nothing else. The words of a caption decide only for a file that could not be
 * captured either, so that a note about imports stays a note.
 */
export function isImportRequest(
  message: InboundMessage,
): message is InboundMessage & { attachment: InboundAttachment } {
  const { attachment, kind } = message;
  if (kind !== "document" || attachment === undefined) {
    return false;
  }
  const name = attachment.originalName ?? "";
  return (
    /\.json$/i.test(name) ||
    attachment.claimedMimeType === "application/json" ||
    (!/\.(md|txt)$/i.test(name) &&
      /\bimport\b/i.test(message.prompt ?? message.text ?? ""))
  );
}

/** A file name comes from outside: one short line without invisible characters. */
function shownName({ originalName }: InboundAttachment): string {
  const line = (originalName ?? "")
    .replace(/[\p{C}\p{Z}]+/gu, " ")
    .trim();
  if (line === "") {
    return "This file";
  }
  return line.length > maxNameLength
    ? `${line.slice(0, maxNameLength)}…`
    : line;
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
}

/** The entries of an export of one chat; undefined when it is something else. */
function entriesOf(content: unknown): unknown[] | undefined {
  if (!isObject(content) || !Array.isArray(content.messages)) {
    return undefined;
  }
  const entries: unknown[] = content.messages;
  const isExport =
    entries.length === 0 ||
    entries.some(
      (entry) =>
        isObject(entry) &&
        (entry.type === "message" || entry.type === "service"),
    );
  return isExport ? entries : undefined;
}

/** Formatted text is a list of plain strings and objects that hold a text. */
function textOf(value: unknown): string | undefined {
  const parts: unknown[] = Array.isArray(value) ? value : [value];
  const texts = parts.map((part) => (isObject(part) ? part.text : part));
  return texts.every((text) => typeof text === "string")
    ? texts.join("")
    : undefined;
}

function sentAt(entry: JsonObject, timeZone: string): string | undefined {
  const { date, date_unixtime: seconds } = entry;
  if (typeof seconds === "string" && /^\d{1,11}$/.test(seconds)) {
    return new Date(Number(seconds) * 1_000).toISOString();
  }
  const [, day, time] =
    typeof date === "string"
      ? (/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})$/.exec(date) ?? [])
      : [];
  if (
    day === undefined ||
    time === undefined ||
    Number.isNaN(Date.parse(`${day}T${time}Z`))
  ) {
    return undefined;
  }
  return instantOf(day, time, timeZone).toISOString();
}

/** Reads one entry; undefined for a service message, which is no message. */
function readEntry(
  entry: unknown,
  exportId: string,
  { timeZone, provider }: ImportDeps,
): ImportedMessage | keyof LeftOut | undefined {
  if (!isObject(entry)) {
    return "unreadable";
  }
  if (entry.type === "service") {
    return undefined;
  }
  const text = textOf(entry.text);
  const at = sentAt(entry, timeZone);
  if (
    entry.type !== "message" ||
    typeof entry.id !== "number" ||
    text === undefined ||
    at === undefined
  ) {
    return "unreadable";
  }
  const [, authorId] =
    typeof entry.from_id === "string"
      ? (/^user(\d+)$/.exec(entry.from_id) ?? [])
      : [];
  if (authorId !== undefined && authorId === provider.botId) {
    return "fromBot";
  }
  if (text.trim() === "") {
    return "withoutText";
  }
  return {
    messageId: `${exportId}${String(entry.id)}`,
    text,
    sentAt: at,
    ...(authorId === undefined ? {} : { authorId }),
    ...(typeof entry.from === "string" ? { authorName: entry.from } : {}),
  };
}

function report(
  imported: number,
  skipped: number,
  { withoutText, fromBot, unreadable }: LeftOut,
): string {
  const leftOut = [
    ...(withoutText === 0 ? [] : [`${String(withoutText)} without text`]),
    ...(fromBot === 0 ? [] : [`${String(fromBot)} of my own`]),
    ...(unreadable === 0
      ? []
      : [`${String(unreadable)} that I could not read`]),
  ];
  return [
    `Imported ${String(imported)}, skipped ${String(skipped)}.`,
    ...(skipped === 0 ? [] : ["This chat remembered the skipped ones already."]),
    ...(leftOut.length === 0
      ? []
      : [`Left out besides: ${leftOut.join(", ")}.`]),
  ].join(" ");
}

/** Imports the attached export and tells what came of it. */
export async function importHistory(
  grant: Grant<"import">,
  attachment: InboundAttachment,
  deps: ImportDeps,
): Promise<ImportReply> {
  Grant.require(grant, "import");
  const name = shownName(attachment);
  if ((attachment.byteLength ?? 0) > maxDownloadBytes) {
    return {
      text: `${name} is larger than 20 MB, and Telegram gives a bot no larger file. Please export a shorter period at a time, without media, and attach each result.json.`,
    };
  }
  let bytes: Uint8Array;
  try {
    bytes = await withRetry(
      () => deps.provider.downloadAttachment(attachment),
      deps.retry,
    );
  } catch (error) {
    return {
      text: isRetryable(error)
        ? `I could not fetch ${name} from Telegram. Please attach it again later.`
        : `I could not fetch ${name}: Telegram refused. It gives a bot no file larger than 20 MB; please attach a smaller export.`,
      failure: failureReason(error),
    };
  }

  const content = parseJson(bytes);
  if (isObject(content) && isObject(content.chats)) {
    return {
      text: `${name} is an export of a whole account. I import the history of one chat, so that nothing of another gets in here. ${howToExport}`,
    };
  }
  const entries = entriesOf(content);
  if (entries === undefined) {
    return {
      text: `${name} is not a Telegram Desktop export of a chat. ${howToExport}`,
    };
  }

  // Every chat numbers its messages from 1, so the number alone could take a
  // message of another export for one that is imported already.
  const { id } = content as JsonObject;
  const exportId = typeof id === "number" ? `${String(id)}/` : "";
  const leftOut: LeftOut = { withoutText: 0, fromBot: 0, unreadable: 0 };
  let imported = 0;
  let skipped = 0;
  for (let start = 0; start < entries.length; start += batchSize) {
    const batch: ImportedMessage[] = [];
    for (const entry of entries.slice(start, start + batchSize)) {
      const read = readEntry(entry, exportId, deps);
      if (typeof read === "string") {
        leftOut[read] += 1;
      } else if (read !== undefined) {
        batch.push(read);
      }
    }
    if (batch.length > 0) {
      const result = deps.memory.importMessages(deps.scope, batch);
      imported += result.imported;
      skipped += result.skipped;
    }
    // Messages that arrive meanwhile are captured here.
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { text: report(imported, skipped, leftOut) };
}
