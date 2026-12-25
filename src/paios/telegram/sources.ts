import type { WebPage } from "../actions/web-links.js";
import type { ChatRecord } from "../knowledge/chat-memory.js";
import type { RetrievedRecord } from "../synthesis/provider.js";
import { localDate } from "../time-zone.js";

/** How a reply points at the records it came from (ADR-0009 §2). */
export interface Citation {
  recordId: string;
  sourceReference: string;
  title: string | null;
  /** False for a record of the owner library, which belongs to no chat. */
  fromChat: boolean;
  /** Set for a message of another chat, which cannot be shown here. */
  elsewhere?: true;
  author: string | null;
  /** The local day the message was sent or the record was captured. */
  date: string;
}

/** Longer lists end with a count of the rest. */
export const maxListedSources = 10;

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

/** When a record was said, or captured when nobody said it. */
export function timeOf(record: ChatRecord): string {
  return record.message?.sentAt ?? record.capturedAt;
}

/** A name is chosen by its owner and must not fake a line of the list. */
export function authorName(written: string | null | undefined): string | null {
  const name = written?.replace(/\s+/g, " ").trim() ?? "";
  return name.length === 0 ? null : name;
}

function authorOf(record: ChatRecord): string | null {
  return authorName(record.message?.authorName);
}

export function toCitation(record: ChatRecord, timeZone: string): Citation {
  return {
    recordId: record.id,
    sourceReference: record.sourceReference,
    title: record.title,
    fromChat: record.message !== null,
    author: authorOf(record),
    date: localDate(timeOf(record), timeZone),
  };
}

/** The record as the model sees it. */
export function toRetrieved(
  record: ChatRecord,
  timeZone: string,
): RetrievedRecord {
  const author = authorOf(record);
  return {
    recordId: record.id,
    title: record.title,
    sourceReference: record.sourceReference,
    text: record.normalizedText,
    ...(author === null ? {} : { author }),
    sentOn: localDate(timeOf(record), timeZone),
  };
}

/** Who said it, when, and where. */
export function describe(citation: Citation): string {
  const { author, date, title, fromChat, elsewhere } = citation;
  if (!fromChat) {
    return `${clip(title ?? "untitled note", 60)}, ${date}, your library`;
  }
  const what = title === null ? "" : ` — ${clip(title, 60)}`;
  return `${clip(author ?? "unknown author", 40)}, ${date}, ${elsewhere === true ? "another" : "this"} chat${what}`;
}

/** Where it was said, and how to see it when that is possible here. */
export function describeSource(citation: Citation): string {
  return citation.elsewhere === true
    ? describe(citation)
    : `${describe(citation)}\n   /show ${citation.recordId}`;
}

/** Record ids in the model's text become the numbers of the list below it. */
function withNumbers(text: string, citations: Citation[]): string {
  return citations.reduce(
    (result, { recordId }, index) =>
      result
        .replaceAll(`[record ${recordId}]`, `[${index + 1}]`)
        .replaceAll(recordId, String(index + 1)),
    text,
  );
}

/**
 * The text with its numbered sources.
 * `note` qualifies the list, for example when the text names no source.
 */
export function withSources(
  text: string,
  citations: Citation[],
  note?: string,
): string {
  const rest = citations.length - maxListedSources;
  const list =
    citations.length === 0
      ? ""
      : [
          `\n\nSources:${note === undefined ? "" : ` (${note})`}`,
          ...citations
            .slice(0, maxListedSources)
            .map(
              (citation, index) =>
                `${index + 1}. ${describeSource(citation)}`,
            ),
          ...(rest > 0 ? [`…and ${rest} more`] : []),
        ].join("\n");
  return withNumbers(text, citations) + list;
}

/**
 * The text with what it took from the chat and, apart from that, the pages it
 * names, numbered on. When it names no page, all that the search found is
 * listed, and the list says so.
 */
export function withWebSources(
  text: string,
  { records, pages }: { records: Citation[]; pages: readonly WebPage[] },
): string {
  const mark = /\bweb-\d+\b/g;
  const marks = new Set(text.match(mark));
  const named = pages.filter(({ id }) => marks.has(id));
  const listed = named.length > 0 ? named : pages;
  const numbered = listed.map((page, index) => ({
    ...page,
    number: records.length + index + 1,
  }));
  const numbers = new Map(numbered.map(({ id, number }) => [id, String(number)]));
  const answer = text
    .replace(mark, (id) => numbers.get(id) ?? id)
    // The model made it up.
    .replace(/ ?\[web-\d+\]/g, "")
    .trim();
  return [
    withSources(
      answer === ""
        ? "I could not put an answer together from what the search found."
        : answer,
      records,
    ),
    "",
    `From the web:${named.length > 0 ? "" : " (what the search found; the answer names none)"}`,
    ...numbered.map(({ number, title, url }) => `${number}. ${title}\n   ${url}`),
  ].join("\n");
}
