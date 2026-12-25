import type { KnowledgeSourceType } from "../types.js";
import type {
  ChatListItem,
  ChatRecord,
  ScopedMemory,
  TimeRange,
} from "../knowledge/chat-memory.js";
import { KnowledgeInputError } from "../knowledge/records.js";
import {
  toSearchQuery,
  type AnswerSynthesisProvider,
  type KnownPreferences,
  type SynthesisOutcome,
} from "../synthesis/provider.js";
import { systemTimeZone } from "../time-zone.js";
import type { DialogueStore } from "./dialogue.js";
import {
  timeOf,
  toCitation,
  toRetrieved,
  withSources,
  type Citation,
} from "./sources.js";

/**
 * Source-backed ask orchestration (ADR-0006): retrieve with lexical search
 * inside the asking chat's scope (ADR-0009 §1), synthesise only from the
 * retrieved local records, and always surface the underlying sources so
 * traceability does not depend on the model's text.
 */

export interface AskResult {
  /** `too-long`: there are records, but none fits into one answer. */
  outcome: SynthesisOutcome | "too-long";
  answer: string;
  /** Oldest first; for `too-long` the records that did not fit. */
  citations: Citation[];
  /** False when the answer names no source and the citations are what was found. */
  namesSources: boolean;
  /** How many of the records found were left out, and of how many. */
  leftOut: number;
  total: number;
}

export const maxAskSources = 5;

/**
 * Messages read before and after each found one. The answer often lies next to
 * the words of the question: "We stay four nights" says nothing of a hotel.
 */
const neighbourCount = 2;
/** Neighbours are context, so a long one must not crowd out what was found. */
const maxNeighbourCharacters = 4_000;

/**
 * What a model may read of the memory at once. It fits the context window also
 * in Ukrainian, at about two characters per token, headings included.
 */
export const maxReadCharacters = 10_000;
const headingCharacters = 100;

function costOf({ title, normalizedText }: ChatRecord): number {
  return (title?.length ?? 0) + normalizedText.length + headingCharacters;
}

/** The records that fit, whole; the first come first. */
export function withinBudget(
  records: readonly ChatRecord[],
  room = maxReadCharacters,
): ChatRecord[] {
  return records.filter((record) => {
    const cost = costOf(record);
    const fits = cost <= room;
    room -= fits ? cost : 0;
    return fits;
  });
}

/** Says so when something did not fit; one line or none. */
export function leftOutNotice(leftOut: number, total: number): string[] {
  return leftOut === 0
    ? []
    : [`(${leftOut} of ${total} messages did not fit and are left out.)`];
}

function withNeighbours(
  chat: ScopedMemory,
  found: ChatRecord[],
  room: number,
): ChatRecord[] {
  const gathered = new Map(found.map((record) => [record.id, record]));
  for (const { id } of found) {
    for (const near of chat.memory.neighbours(chat.scope, id, neighbourCount)) {
      const cost = costOf(near);
      if (!gathered.has(near.id) && cost <= room) {
        gathered.set(near.id, near);
        room -= cost;
      }
    }
  }
  return [...gathered.values()].sort(
    (one, other) => Date.parse(timeOf(one)) - Date.parse(timeOf(other)),
  );
}

const noSources: AskResult = {
  outcome: "no-sources",
  answer: "",
  citations: [],
  namesSources: false,
  leftOut: 0,
  total: 0,
};

/**
 * What the chat holds on a question: the records found, and with them, oldest
 * first, the messages around them that a model needs to understand them.
 * `found` starts with the best match, and what did not fit into `room` is in
 * `tooLong`; `total` counts all that matched.
 */
export function findRecords(
  chat: ScopedMemory,
  question: string,
  { limit = maxAskSources, room = maxReadCharacters } = {},
): {
  found: ChatRecord[];
  tooLong: ChatRecord[];
  supplied: ChatRecord[];
  total: number;
} {
  const nothing = { found: [], tooLong: [], supplied: [], total: 0 };
  const query = toSearchQuery(question);
  if (query.length === 0) {
    return nothing;
  }

  let hits;
  try {
    hits = chat.memory.search(chat.scope, query);
  } catch (error) {
    // An unparseable query yields no usable sources rather than an error. A
    // storage failure must not look like an empty memory.
    if (!(error instanceof KnowledgeInputError)) {
      throw error;
    }
    return nothing;
  }

  const matching = hits
    .slice(0, limit)
    .map((hit) => chat.memory.get(chat.scope, hit.recordId))
    .filter((record) => record !== null);
  const found = withinBudget(matching, room);
  const left = found.reduce((rest, record) => rest - costOf(record), room);
  return {
    found,
    tooLong: matching.filter((record) => !found.includes(record)),
    supplied: withNeighbours(
      chat,
      found,
      Math.min(left, maxNeighbourCharacters),
    ),
    total: hits.length,
  };
}

/** What is known of the people of the chat, with the source of each entry. */
export interface SuppliedPreferences extends KnownPreferences {
  citations: Citation[];
}

export async function answerQuestion(
  chat: ScopedMemory,
  question: string,
  provider: AnswerSynthesisProvider,
  timeZone = systemTimeZone(),
  preferences?: SuppliedPreferences,
): Promise<AskResult> {
  const { found, tooLong, supplied } = findRecords(chat, question);
  const counts = {
    leftOut: tooLong.length,
    total: found.length + tooLong.length,
  };
  const unanswered: AskResult =
    tooLong.length === 0
      ? noSources
      : {
          ...noSources,
          ...counts,
          outcome: "too-long",
          citations: tooLong.map((record) => toCitation(record, timeZone)),
        };
  const known = preferences?.citations ?? [];
  if (found.length === 0 && known.length === 0) {
    return unanswered;
  }
  const result = await provider.synthesize({
    question,
    records: supplied.map((record) => toRetrieved(record, timeZone)),
    ...(preferences === undefined ? {} : { preferences }),
  });
  const namesSources = result.citedRecordIds.length > 0;
  if (found.length === 0 && !namesSources) {
    // The preferences had nothing to do with the question.
    return unanswered;
  }
  const cited = namesSources
    ? result.citedRecordIds
    : found.map((record) => record.id);
  return {
    outcome: result.outcome,
    answer: result.answer,
    citations: [
      ...supplied.map((record) => toCitation(record, timeZone)),
      // One message may have taught several, and may be among the records.
      ...known.filter(
        ({ recordId }, index) =>
          !supplied.some(({ id }) => id === recordId) &&
          known.findIndex((other) => other.recordId === recordId) === index,
      ),
    ].filter(({ recordId }) => cited.includes(recordId)),
    namesSources,
    ...counts,
  };
}

export type SummarizeSelector =
  | { recordId: string }
  | { recent: { sourceTypes?: KnowledgeSourceType[]; limit?: number } }
  | { range: TimeRange; sourceTypes?: KnowledgeSourceType[] };

export interface SummarizeOutcome {
  /** `too-long`: there are records, but none fits into one summary. */
  outcome: "summarized" | "no-records" | "too-long";
  summary: string;
  recordIds: string[];
  /** The summarized records, oldest first. */
  citations: Citation[];
  /** How many of the selected records were left out, and of how many. */
  leftOut: number;
  total: number;
}

export const maxSummarizeSources = 5;

/** "Notes" covers chat messages too: to a person both are what was written. */
function writtenTypes(types: KnowledgeSourceType[]): KnowledgeSourceType[] {
  return types.includes("note") ? [...types, "message"] : types;
}

/** The newest records people put into the chat, without what they asked the bot. */
export function recentRecords(
  chat: ScopedMemory,
  filter: { sourceTypes?: KnowledgeSourceType[]; limit?: number },
): ChatListItem[] {
  const { sourceTypes, limit } = filter;
  return chat.memory.list(chat.scope, {
    statementsOnly: true,
    ...(sourceTypes === undefined
      ? {}
      : { sourceTypes: writtenTypes(sourceTypes) }),
    ...(limit === undefined ? {} : { limit }),
  });
}

function readyRecord(chat: ScopedMemory, id: string): ChatRecord | null {
  const record = chat.memory.get(chat.scope, id);
  return record?.state === "ready" ? record : null;
}

/**
 * Summarize selected records (ADR-0008, Phase 3 B): a specific record by id, a
 * recent set by type, or everything said in a period, read by time. Returns
 * no-records when the selection is empty rather than calling the model. Nothing
 * is persisted.
 */
export async function summarizeRecords(
  chat: ScopedMemory,
  selector: SummarizeSelector,
  provider: AnswerSynthesisProvider,
  timeZone = systemTimeZone(),
): Promise<SummarizeOutcome> {
  let selected: ChatRecord[];
  if ("range" in selector) {
    selected = chat.memory.between(
      chat.scope,
      selector.range,
      writtenTypes(selector.sourceTypes ?? []),
    );
  } else {
    const ids =
      "recordId" in selector
        ? [selector.recordId]
        : recentRecords(chat, {
            ...selector.recent,
            limit: Math.min(
              selector.recent.limit ?? maxSummarizeSources,
              maxSummarizeSources,
            ),
          })
            .map((item) => item.id)
            .reverse();
    selected = ids
      .map((id) => readyRecord(chat, id))
      .filter((record) => record !== null);
  }
  // The newest are kept.
  const records = withinBudget(selected.reverse()).reverse();
  const counts = {
    leftOut: selected.length - records.length,
    total: selected.length,
  };
  if (records.length === 0) {
    return {
      outcome: selected.length === 0 ? "no-records" : "too-long",
      summary: "",
      recordIds: [],
      citations: [],
      ...counts,
    };
  }
  const result = await provider.summarize({
    records: records.map((record) => toRetrieved(record, timeZone)),
  });
  return {
    outcome: "summarized",
    summary: result.summary,
    recordIds: result.recordIds,
    citations: records
      .filter((record) => result.recordIds.includes(record.id))
      .map((record) => toCitation(record, timeZone)),
    ...counts,
  };
}

// A question about the user's OWN stored facts must be answered only via
// grounded retrieval, never open invention (ADR-0007). We bias toward grounded
// (a false positive merely yields a harmless "couldn't find" reply, while a
// false negative risks an ungrounded personal claim), but the pattern is kept
// tight enough that ordinary advice/how-to questions stay in open assist:
//   1. possessives — "my"/"mine", and "мій" in all its forms;
//   2. interrogative recall — "do/does/did I have/note/save/record/…";
//   3. first-person declarative recall — "I noted/saved/recorded/…";
//   4. perfect-tense recall questions — "have/had I …".
// It deliberately excludes the object pronoun "me" ("give me", "tell me"),
// advice modals with a bare subject ("can/could/should/would/will I …",
// "was/were/am I …"), and bare "I have/had" ("I have a question …"), which are
// ordinary conversational requests rather than questions about stored facts.
// `\b` knows only Latin letters, so the Ukrainian words are bounded by \p{L}.
export const personalFactPattern =
  /(?<!\p{L})(мій|мо(я|є|ї|ю|го|єї|їй|єю|єму|му|їм|їх|їми))(?!\p{L})|\b(my|mine)\b|\b(do|does|did)\s+i\s+(have|had|noted?|recorded?|saved?|wrote|written|said|mentioned?|told|logged?|captured?)\b|\bi\s+(noted|recorded|saved|wrote|said|mentioned|told|logged|captured)\b|\b(have|has|had)\s+i\b/iu;

export interface ConversationDeps extends ScopedMemory {
  synthesis: AnswerSynthesisProvider;
  /** Defaults to the system zone. */
  timeZone?: string;
  /** Absent where none may be used, or none is known. */
  preferences?: SuppliedPreferences;
}

/** Records the question and its reply as turns of the conversation. */
async function asTurn(
  store: DialogueStore,
  key: string,
  question: string,
  answer: () => Promise<string>,
): Promise<string> {
  store.appendTurn(key, { role: "user", text: question, at: Date.now() });
  const reply = await answer();
  store.appendTurn(key, { role: "assistant", text: reply, at: Date.now() });
  return reply;
}

/** Answers only from what is stored, in either mode; assist mode says so. */
export async function answerFromRecords(
  deps: ConversationDeps,
  key: string,
  question: string,
  store: DialogueStore,
): Promise<string> {
  const label =
    store.getMode(key) === "assist" ? "[assist · grounded lookup]\n" : "";
  return asTurn(store, key, question, async () => {
    const result = await answerQuestion(
      deps,
      question,
      deps.synthesis,
      deps.timeZone,
      deps.preferences,
    );
    return `${label}${formatAnswerReply(result)}`;
  });
}

/**
 * Mode-aware multi-turn handler (ADR-0007). Grounded mode is the unchanged
 * Phase 2 path. Assist mode converses openly for general questions but routes
 * any personal-fact question through grounded retrieval, labelling the reply so
 * the active contract is always visible. Turns are recorded in the ephemeral,
 * in-memory dialogue store; nothing is persisted.
 */
export async function handleConversation(
  deps: ConversationDeps,
  key: string,
  question: string,
  store: DialogueStore,
): Promise<string> {
  if (store.getMode(key) === "grounded" || personalFactPattern.test(question)) {
    return answerFromRecords(deps, key, question, store);
  }
  return asTurn(store, key, question, async () => {
    // Exclude the just-appended user turn; it is passed as `message`.
    const context = store.recentTurns(key).slice(0, -1);
    const result = await deps.synthesis.converse({
      message: question,
      context,
      ...(deps.preferences === undefined
        ? {}
        : { preferences: deps.preferences }),
    });
    return `[assist] ${result.reply}`;
  });
}

export function formatAnswerReply(result: AskResult): string {
  if (result.outcome === "no-sources") {
    return "I couldn't find anything about that in this chat's memory.";
  }
  if (result.outcome === "too-long") {
    return withSources(
      "What I found on that is too long for one answer.",
      result.citations,
    );
  }
  return [
    ...leftOutNotice(result.leftOut, result.total),
    result.outcome === "refused" || result.answer.trim().length === 0
      ? "I couldn't answer that from your stored knowledge."
      : withSources(
          result.answer,
          result.citations,
          result.namesSources
            ? undefined
            : "what the search found; the answer names none",
        ),
  ].join("\n\n");
}
