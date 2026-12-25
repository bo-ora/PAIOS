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
  /** Whose permissions to show: an alias, or one's own. */
  | { kind: "permissions"; alias?: string }
  /** Shows the model that serves the chat, or changes it. */
  | { kind: "model"; choice?: string }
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

// Recency/metadata recall (ADR-0008, Phase 3 A): anchored structural phrases so
// ordinary notes are not hijacked. Content questions still reach `ask`/capture.
const recencyPattern =
  /^(\/recent|\/latest|latest|recent|my (recent|last)\b|what did i capture)\b/i;
const voicePattern = /\b(voice|audio|recording|transcript)s?\b/i;
const notePattern = /\bnotes?\b/i;
const documentPattern = /\b(documents?|files?)\b/i;

// Whole messages only: "підсумок за сьогодні: все купили" is a statement.
const ukrainianSummary =
  /^(підсумуй(те)?|((зроби|дай)(те)? )?підсумок)( [\p{L}'’]+){1,5}[.!?]*$/iu;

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
      alias: text.slice("/permissions ".length).trim(),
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

  if (text.startsWith("/show ")) {
    const recordId = text.slice("/show ".length).trim();
    return recordId.length === 0
      ? { kind: "help" }
      : { kind: "inspect", recordId };
  }

  const period = findPeriod(text);
  if (
    period !== undefined &&
    (/^\/?summari[sz]e\b/i.test(text) || ukrainianSummary.test(text))
  ) {
    const sourceTypes = recallSourceTypes(text);
    return {
      kind: "summarize",
      recent: { ...(sourceTypes.length > 0 ? { sourceTypes } : {}), period },
    };
  }
  if (text === "/summarize" || /^summari[sz]e\b/i.test(text)) {
    const sourceTypes = recallSourceTypes(text);
    return {
      kind: "summarize",
      ...(sourceTypes.length > 0 ? { recent: { sourceTypes } } : {}),
    };
  }
  if (text.startsWith("/summarize ")) {
    const recordId = text.slice("/summarize ".length).trim();
    return recordId.length === 0
      ? { kind: "summarize" }
      : { kind: "summarize", recordId };
  }

  if (recencyPattern.test(text)) {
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
