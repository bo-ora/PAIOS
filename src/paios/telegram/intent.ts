import type { KnowledgeSourceType } from "../types.js";
import type { Mode } from "./dialogue.js";
import type { InboundMessage } from "./messaging.js";
import { findPeriod, type Period } from "./period.js";

/**
 * What a message says by its form alone: commands and fixed phrases, read
 * without a model. Any other text is `capture`, or `ask` when it looks like a
 * question; `isFreeText` tells that the request interpreter must read it
 * (ADR-0009 §5) and that the form is only a first guess.
 */
export type Intent =
  | { kind: "capture" }
  | { kind: "ask"; question: string }
  | { kind: "inspect"; recordId: string }
  | { kind: "recall"; sourceTypes?: KnowledgeSourceType[] }
  | {
      kind: "summarize";
      recordId?: string;
      recent?: { sourceTypes?: KnowledgeSourceType[]; period?: Period };
    }
  | { kind: "set-mode"; mode: Mode }
  /** Whose permissions to show, by an alias or a mention; else one's own. */
  | { kind: "permissions"; person?: string }
  /** Shows the model that serves the chat, or changes it. */
  | { kind: "model"; choice?: string }
  /** The guided tour: starts it, skips its current step, or ends it. */
  | { kind: "demo"; action: "start" | "next" | "stop" }
  | { kind: "help" };

function recallSourceTypes(text: string): KnowledgeSourceType[] {
  // "voice note" is audio, not a note: voice/audio phrasing takes precedence.
  if (voicePattern.test(text)) {
    return ["audio"];
  }
  const types: KnowledgeSourceType[] = [];
  if (notePattern.test(text)) {
    types.push("note");
  }
  if (documentPattern.test(text)) {
    types.push("managed-file");
  }
  return types;
}

// Listings and summaries (ADR-0008, Phase 3 A and B), read as whole messages
// only: "my last day at work is 12 January" is a statement, and "summarize our
// hotel options" names a topic, so both are for the request interpreter.
const recordKind =
  "(?:(?:voice|audio)(?: (?:notes?|messages?|recordings?))?|notes?|recordings?|transcripts?|documents?|files?)";
const listedPeriod = "(?:today|yesterday|this week|last week)";
const recencyCommand = /^\/(recent|latest)\b/i;
const recencyPhrase = new RegExp(
  `^(?:(?:latest|recent|my (?:recent|last))(?: (?:${recordKind}|messages?|records?))?|what did i capture(?: ${listedPeriod})?)[.!?]*$`,
  "i",
);
const summaryPhrase = new RegExp(
  `^/?summari[sz]e(?: (?:this|that|it)|(?: (?:(?:the|my|our) )?(?:(?:recent|latest|last) )?${recordKind})?(?: (?:(?:from|of|for) )?${listedPeriod})?)[.!?]*$`,
  "i",
);
const ukrainianSummary =
  /^(підсумуй(те)?|((зроби|дай)(те)? )?підсумок)( (цей )?чат)?( за)? (сьогодні|вчора|учора|(цей|минулий) тиждень|(цього|минулого) тижня)[.!?]*$/iu;
const voicePattern = /\b(voice|audio|recording|transcript)s?\b/i;
const notePattern = /\bnotes?\b/i;
const documentPattern = /\b(documents?|files?)\b/i;

// Guesses a question by its form, for as long as no model has read the message
// (TD-009). A comma after an opening question word usually makes it a
// statement: "when we get home, water the plants".
const questionMark = /\?(\s|$)/;
const openingQuestionWord =
  /^(what|who|whom|whose|which|where|when|why|how|що|хто|кого|кому|чий|який|яка|яке|які|де|куди|звідки|коли|чому|навіщо|як|скільки|чи)(?![\p{L}\p{N}'’])[^,]*$/iu;
// A request to look into what is stored.
const searchRequest =
  /\b(search|find|look (in|through))\b.*\b(chats?|memory|notes?|messages?|history)\b|(?<!\p{L})(знайди|пошукай|шукай|покажи)(?!\p{L}).*(?<!\p{L})(чат|пам['’]ят|нотат|повідомлен)/iu;

const explicitAsk = /^(\/ask |\?)/;
/** The tour's commands, and nothing else that begins like them. */
const tourCommand = /^\/demo(?: +(next|stop))?$/;

function isQuestion(text: string): boolean {
  return (
    questionMark.test(text) ||
    openingQuestionWord.test(text) ||
    searchRequest.test(text)
  );
}

/** What the message asks for, read without the bot's own name. */
export function parseIntent(message: InboundMessage): Intent {
  const written = message.prompt ?? message.text;
  if (message.kind !== "text" || written === undefined) {
    return { kind: "capture" };
  }
  const text = written.trim();
  if (text.length === 0) {
    return { kind: "help" };
  }

  if (text === "/start" || text === "/help") {
    return { kind: "help" };
  }

  if (text === "/grounded") {
    return { kind: "set-mode", mode: "grounded" };
  }
  if (text === "/assist" || text === "/chat") {
    return { kind: "set-mode", mode: "assist" };
  }

  if (explicitAsk.test(text)) {
    const question = (text.startsWith("?")
      ? text.slice(1)
      : text.slice("/ask ".length)
    ).trim();
    return question.length === 0 ? { kind: "help" } : { kind: "ask", question };
  }
  if (text === "/permissions") {
    return { kind: "permissions" };
  }
  if (text.startsWith("/permissions ")) {
    return {
      kind: "permissions",
      person: text.slice("/permissions ".length).trim(),
    };
  }
  if (text === "/model") {
    return { kind: "model" };
  }
  if (text.startsWith("/model ")) {
    return { kind: "model", choice: text.slice("/model ".length).trim() };
  }
  if (text === "/ask") {
    return { kind: "help" };
  }
  const tour = tourCommand.exec(text);
  if (tour !== null) {
    return {
      kind: "demo",
      action: tour[1] === "next" || tour[1] === "stop" ? tour[1] : "start",
    };
  }

  if (text.startsWith("/show ")) {
    const recordId = text.slice("/show ".length).trim();
    return recordId.length === 0
      ? { kind: "help" }
      : { kind: "inspect", recordId };
  }

  if (summaryPhrase.test(text) || ukrainianSummary.test(text)) {
    const period = findPeriod(text);
    const sourceTypes = recallSourceTypes(text);
    const recent = {
      ...(sourceTypes.length > 0 ? { sourceTypes } : {}),
      ...(period === undefined ? {} : { period }),
    };
    return {
      kind: "summarize",
      ...(Object.keys(recent).length > 0 ? { recent } : {}),
    };
  }
  if (text.startsWith("/summarize ")) {
    return {
      kind: "summarize",
      recordId: text.slice("/summarize ".length).trim(),
    };
  }

  if (recencyCommand.test(text) || recencyPhrase.test(text)) {
    const sourceTypes = recallSourceTypes(text);
    return {
      kind: "recall",
      ...(sourceTypes.length > 0 ? { sourceTypes } : {}),
    };
  }

  if (isQuestion(text)) {
    return { kind: "ask", question: text };
  }

  return { kind: "capture" };
}

/** Whether the intent is only a guess from the form of the words. */
export function isFreeText(message: InboundMessage, intent: Intent): boolean {
  const text = (message.prompt ?? message.text ?? "").trim();
  return (
    message.kind === "text" &&
    (intent.kind === "capture" ||
      (intent.kind === "ask" && !explicitAsk.test(text)))
  );
}
