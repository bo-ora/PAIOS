import type { ScopedMemory } from "../knowledge/chat-memory.js";
import { Grant, type Person } from "../people/people.js";
import type { AnswerSynthesisProvider } from "../synthesis/provider.js";
import {
  answerFromRecords,
  findRecords,
  handleConversation,
  leftOutNotice,
  personalFactPattern,
  recentRecords,
  summarizeRecords,
  type SummarizeOutcome,
  type SummarizeSelector,
  type SuppliedPreferences,
} from "./ask.js";
import type { DialogueStore } from "./dialogue.js";
import type { Intent } from "./intent.js";
import type { RecordAction, ReplyFile } from "./messaging.js";
import { periodRange, type Period } from "./period.js";
import { formatRecallReply, formatRecordView } from "./recall.js";
import { withSources } from "./sources.js";

/**
 * Everything that shows a chat what it holds. Each function takes the right to
 * ask, so none can be reached without a permission check (ADR-0009 §4).
 */

export interface ProcessedReply {
  text: string;
  /** Sent before the text. */
  file?: ReplyFile;
  actions?: RecordAction[];
  /** For the log only: why the request could not be served. */
  failure?: string;
}

/** The chat being served, and what the tools need to serve it. */
export interface ChatContext extends ScopedMemory {
  key: string;
  store: DialogueStore;
  synthesis: AnswerSynthesisProvider;
  timeZone: string;
  /** What is known of the people in the chat; nothing unless all are trusted. */
  preferences: (asker: Person) => Promise<SuppliedPreferences | undefined>;
}

type AskGrant = Grant<"ask">;

export function viewSummarizeActions(recordId: string): RecordAction[] {
  return [
    { label: "👁 View", payload: `view:${recordId}` },
    { label: "📝 Summarize", payload: `sum:${recordId}` },
  ];
}

function formatSummaryReply(
  outcome: SummarizeOutcome,
  period?: Period,
): string {
  if (outcome.outcome === "no-records") {
    return period === undefined
      ? "I couldn't find that record to summarize."
      : `I found no messages from ${period} in this chat.`;
  }
  if (outcome.outcome === "too-long") {
    return "That is too long for one summary.";
  }
  if (outcome.summary.trim().length === 0) {
    return "I couldn't produce a summary from that.";
  }
  const { leftOut, total, summary, citations } = outcome;
  return withSources(
    [...leftOutNotice(leftOut, total), summary].join("\n\n"),
    citations,
  );
}

export function viewRecord(
  grant: AskGrant,
  chat: ChatContext,
  recordId: string,
): ProcessedReply {
  Grant.require(grant, "ask");
  const record = chat.memory.get(chat.scope, recordId);
  if (record === null) {
    return { text: `Record not found: ${recordId}` };
  }
  chat.store.setLastRecordId(chat.key, record.id);
  return { text: formatRecordView(record) };
}

export function listRecent(
  grant: AskGrant,
  chat: ChatContext,
  intent: Extract<Intent, { kind: "recall" }>,
): ProcessedReply {
  Grant.require(grant, "ask");
  const items = recentRecords(chat, intent);
  const { text } = formatRecallReply(items, chat.timeZone);
  const top = items[0];
  return top === undefined
    ? { text }
    : { text, actions: viewSummarizeActions(top.id) };
}

const whatToSummarize =
  "Tell me what to summarize — e.g. 'summarize today', /summarize <id>, 'summarize my recent notes', or view a record first.";

export async function summarize(
  grant: AskGrant,
  chat: ChatContext,
  intent: Omit<Extract<Intent, { kind: "summarize" }>, "kind">,
  /** When it was asked: that day is the asker's "today", however late it arrives. */
  askedAt: string,
): Promise<ProcessedReply> {
  Grant.require(grant, "ask");
  const { period, ...recent } = intent.recent ?? {};
  let selector: SummarizeSelector;
  if (period !== undefined) {
    const range = periodRange(period, askedAt, chat.timeZone);
    selector = { ...recent, range };
  } else if (intent.recordId !== undefined) {
    selector = { recordId: intent.recordId };
  } else if (intent.recent !== undefined) {
    selector = { recent };
  } else {
    const last = chat.store.lastRecordId(chat.key);
    if (last === undefined) {
      return { text: whatToSummarize };
    }
    selector = { recordId: last };
  }
  const outcome = await summarizeRecords(
    chat,
    selector,
    chat.synthesis,
    chat.timeZone,
  );
  return { text: formatSummaryReply(outcome, period) };
}

async function replyWith(
  handle: typeof handleConversation,
  grant: AskGrant,
  chat: ChatContext,
  words: string,
): Promise<ProcessedReply> {
  const { memory, scope, synthesis, timeZone } = chat;
  const preferences = await chat.preferences(grant.person);
  return {
    text: await handle(
      {
        memory,
        scope,
        synthesis,
        timeZone,
        ...(preferences === undefined ? {} : { preferences }),
      },
      chat.key,
      words,
      chat.store,
    ),
  };
}

export async function converse(
  grant: AskGrant,
  chat: ChatContext,
  words: string,
): Promise<ProcessedReply> {
  Grant.require(grant, "ask");
  return replyWith(handleConversation, grant, chat, words);
}

/**
 * Answers a wish for a summary that names no period from what is said on its
 * topic, or from the open conversation it follows.
 */
export async function summarizeTopic(
  grant: AskGrant,
  chat: ChatContext,
  words: string,
): Promise<ProcessedReply> {
  Grant.require(grant, "ask");
  const { store, key } = chat;
  const followsTalk =
    store.getMode(key) === "assist" &&
    !personalFactPattern.test(words) &&
    store.recentTurns(key).length > 0;
  if (followsTalk) {
    return converse(grant, chat, words);
  }
  return findRecords(chat, words).total === 0
    ? { text: whatToSummarize }
    : replyWith(answerFromRecords, grant, chat, words);
}
