import * as assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { createPeople } from "../../src/paios/people/people.js";
import type { AnswerSynthesisProvider } from "../../src/paios/synthesis/provider.js";
import type { InboundMessage } from "../../src/paios/telegram/messaging.js";
import {
  workspaceKey,
  parseCallbackPayload,
} from "../../src/paios/telegram/messaging.js";
import { parseIntent } from "../../src/paios/telegram/intent.js";
import {
  formatRecallReply,
  formatRecordView,
} from "../../src/paios/telegram/recall.js";
import type { KnowledgeRecord } from "../../src/paios/types.js";
import {
  defaultOllamaHost,
  defaultSynthesisModel,
  resolveSynthesisConfig,
  resolveTelegramConfig,
  resolveTimeZone,
  TelegramConfigError,
} from "../../src/paios/telegram/config.js";
import type { FetchLike } from "../../src/paios/http-fetch.js";
import {
  createTelegramProvider,
  normalizeUpdate,
} from "../../src/paios/telegram/telegram-provider.js";
import { addNote, getRecord, searchRecords } from "../../src/paios/knowledge/records.js";
import {
  answerQuestion,
  formatAnswerReply,
  handleConversation,
  personalFactPattern,
  summarizeRecords,
} from "../../src/paios/telegram/ask.js";
import { captureMessage } from "../../src/paios/telegram/capture.js";
import type { InboundUpdate, MessagingProvider } from "../../src/paios/telegram/messaging.js";
import {
  processMessage,
  runAssistant,
  runAssistantOnce,
  type AssistantDeps,
} from "../../src/paios/telegram/assistant.js";
import { createChatRegistry } from "../../src/paios/telegram/chat-registry.js";
import {
  collectTelegramDiagnostics,
  type TelegramDoctorResult,
} from "../../src/paios/telegram/doctor.js";
import { createDialogueStore } from "../../src/paios/telegram/dialogue.js";
import {
  ChatScope,
  createChatMemory,
  type ChatListItem,
  type ScopedMemory,
} from "../../src/paios/knowledge/chat-memory.js";
import { onlyLocal } from "./model-fakes.js";
import {
  callbackUpdate,
  downloadProvider,
  FakeAssistantProvider,
  fakeAudioOptions,
  fakeSynthesis,
  inboundFor,
  inlineTranscription,
  jsonResponse,
  memoryCursorStore,
  scriptedFetch,
  textBody,
  textUpdate,
  unknownMembers,
  wavBytes,
} from "./telegram-fakes.js";

const temporaryRoots: string[] = [];

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "paios-telegram-test-"));
  temporaryRoots.push(root);
  return root;
}

afterEach(() => {
  for (const root of temporaryRoots) {
    rmSync(root, { recursive: true, force: true });
  }
  temporaryRoots.length = 0;
});

/** Chat 100 as the owner's private chat, which also sees the owner library. */
function ownerChat(root: string): ScopedMemory {
  return {
    memory: createChatMemory(root),
    scope: ChatScope.of(
      { channel: "telegram", chatId: "100" },
      { ownerLibrary: true },
    ),
  };
}

function textMessage(text: string): InboundMessage {
  return {
    provider: "telegram",
    messageId: "1",
    workspace: { channel: "telegram", chatId: "100" },
    chatType: "private",
    addressed: true,
    senderId: "100",
    kind: "text",
    text,
    timestamp: "2026-06-23T00:00:00.000Z",
    cursor: "1",
  };
}

test("workspaceKey encodes chat-only and chat+thread workspaces", () => {
  assert.equal(
    workspaceKey({ channel: "telegram", chatId: "100" }),
    "telegram:100",
  );
  assert.equal(
    workspaceKey({ channel: "telegram", chatId: "100", threadId: "5" }),
    "telegram:100:5",
  );
});

test("handleConversation grounded mode matches the Phase 2 answer path", async () => {
  const root = temporaryRoot();
  addNote(root, { content: "The spare key is under the blue flowerpot." });
  const store = createDialogueStore();
  const { provider } = fakeSynthesis("It is under the blue flowerpot.");
  const expected = formatAnswerReply(
    await answerQuestion(ownerChat(root), "where is the spare key", provider),
  );
  const reply = await handleConversation(
    { ...ownerChat(root), synthesis: provider },
    "telegram:100",
    "where is the spare key",
    store,
  );
  assert.equal(reply, expected);
});

test("handleConversation assist general question yields a labelled open reply", async () => {
  const root = temporaryRoot();
  const store = createDialogueStore();
  store.setMode("telegram:100", "assist");
  const { provider, converseCalls } = fakeSynthesis("unused");
  const reply = await handleConversation(
    { ...ownerChat(root), synthesis: provider },
    "telegram:100",
    "brainstorm names for a project",
    store,
  );
  assert.match(reply, /^\[assist\]/);
  assert.equal(converseCalls.length, 1);
});

test("handleConversation assist does not treat imperative 'me' as a personal fact", async () => {
  const root = temporaryRoot();
  const store = createDialogueStore();
  store.setMode("telegram:100", "assist");
  const { provider, converseCalls } = fakeSynthesis("unused");
  for (const text of [
    "give me three quick tips for focused work",
    "tell me a joke",
    "show me how to write a haiku",
  ]) {
    const reply = await handleConversation(
      { ...ownerChat(root), synthesis: provider },
      "telegram:100",
      text,
      store,
    );
    assert.match(reply, /^\[assist\]/, text);
    assert.doesNotMatch(reply, /grounded lookup/i, text);
  }
  assert.equal(converseCalls.length, 3);
});

test("handleConversation assist treats general advice questions as open conversation", async () => {
  const root = temporaryRoot();
  const store = createDialogueStore();
  store.setMode("telegram:100", "assist");
  const { provider, converseCalls } = fakeSynthesis("unused");
  const generalQuestions = [
    "can I ask you something",
    "should I use tabs or spaces",
    "how do I center a div",
    "I have a question about React",
    "was I clear enough in that explanation",
    "am I right that promises are eager",
  ];
  for (const text of generalQuestions) {
    const reply = await handleConversation(
      { ...ownerChat(root), synthesis: provider },
      "telegram:100",
      text,
      store,
    );
    assert.match(reply, /^\[assist\]/, text);
    assert.doesNotMatch(reply, /grounded lookup/i, text);
  }
  assert.equal(converseCalls.length, generalQuestions.length);
});

test("handleConversation assist still routes genuine recall phrasings to grounded", async () => {
  const root = temporaryRoot();
  const store = createDialogueStore();
  store.setMode("telegram:100", "assist");
  const { provider, converseCalls } = fakeSynthesis("unused");
  const recallQuestions = [
    "do I have any notes about the meeting",
    "did I save the receipt",
    "have I recorded my weight this week",
    "I noted something about the dentist",
    "what is my blood pressure",
  ];
  for (const text of recallQuestions) {
    const reply = await handleConversation(
      { ...ownerChat(root), synthesis: provider },
      "telegram:100",
      text,
      store,
    );
    assert.match(reply, /grounded lookup/i, text);
  }
  assert.equal(converseCalls.length, 0); // never open invention for recall
});

test("a question about the asker's own things is known in Ukrainian and English", () => {
  for (const text of [
    "підсумуй мої плани",
    "Мій лікар",
    "де моя машина?",
    "моє авто",
    "коли відпустка мого сина",
    "адреса моєї школи",
    "що подарувати моєму сину",
    "що в моїй сумці",
    "знайди мою нотатку",
    "що було на моїм столі",
    "дати моїх поїздок",
    "що з моїми речами",
    "разом із моєю сестрою",
    "what is my blood pressure",
    "is it mine",
  ]) {
    assert.ok(personalFactPattern.test(text), text);
  }
  for (const text of [
    "де найближча мийка",
    "помою посуд",
    "діти миються і моються",
    "яка це мова",
    "купи мотор",
    "твої плани",
    "the army marches",
    "a gold mineshaft",
  ]) {
    assert.ok(!personalFactPattern.test(text), text);
  }
});

test("handleConversation assist personal-fact routes through grounded retrieval", async () => {
  const root = temporaryRoot();
  addNote(root, { content: "My dentist appointment is on Tuesday at 9am." });
  const store = createDialogueStore();
  store.setMode("telegram:100", "assist");
  const { provider, converseCalls } = fakeSynthesis("Tuesday at 9am.");
  const reply = await handleConversation(
    { ...ownerChat(root), synthesis: provider },
    "telegram:100",
    "when is my dentist appointment",
    store,
  );
  assert.match(reply, /grounded lookup/i);
  assert.match(reply, /Sources:/);
  assert.equal(converseCalls.length, 0);
});

test("handleConversation assist personal-fact with no source never fabricates", async () => {
  const root = temporaryRoot();
  const store = createDialogueStore();
  store.setMode("telegram:100", "assist");
  const { provider, converseCalls, requests } = fakeSynthesis("should not be used");
  const reply = await handleConversation(
    { ...ownerChat(root), synthesis: provider },
    "telegram:100",
    "what did i note about my car",
    store,
  );
  assert.match(reply, /grounded lookup/i);
  assert.match(reply, /couldn't find|could not find/i);
  assert.equal(requests.length, 0); // empty retrieval: synthesize never called
  assert.equal(converseCalls.length, 0); // never falls back to open invention
});

test("handleConversation appends user and assistant turns", async () => {
  const root = temporaryRoot();
  const store = createDialogueStore();
  store.setMode("telegram:100", "assist");
  const { provider } = fakeSynthesis("unused");
  await handleConversation(
    { ...ownerChat(root), synthesis: provider },
    "telegram:100",
    "hello there",
    store,
  );
  const turns = store.recentTurns("telegram:100");
  assert.equal(turns.length, 2);
  assert.equal(turns[0]?.role, "user");
  assert.equal(turns[1]?.role, "assistant");
});

test("dialogue store defaults to grounded and toggles mode per key", () => {
  const store = createDialogueStore();
  assert.equal(store.getMode("ws:1"), "grounded");
  store.setMode("ws:1", "assist");
  assert.equal(store.getMode("ws:1"), "assist");
  assert.equal(store.getMode("ws:2"), "grounded");
});

test("dialogue store drops turns older than the ttl and caps at maxTurns", () => {
  let now = 1000;
  const store = createDialogueStore({ ttlMs: 100, maxTurns: 2, now: () => now });
  store.appendTurn("k", { role: "user", text: "old", at: 0 });
  store.appendTurn("k", { role: "user", text: "a", at: 980 });
  store.appendTurn("k", { role: "user", text: "b", at: 990 });
  now = 1001;
  const turns = store.recentTurns("k");
  assert.equal(turns.length, 2);
  assert.deepEqual(turns.map((t) => t.text), ["a", "b"]);
});

test("dialogue store round-trips the last record id per key", () => {
  const store = createDialogueStore();
  assert.equal(store.lastRecordId("k"), undefined);
  store.setLastRecordId("k", "r1");
  assert.equal(store.lastRecordId("k"), "r1");
  assert.equal(store.lastRecordId("other"), undefined);
});

test("parseCallbackPayload parses view/sum tokens and rejects junk", () => {
  assert.deepEqual(parseCallbackPayload("view:abc-123"), {
    action: "view",
    recordId: "abc-123",
  });
  assert.deepEqual(parseCallbackPayload("sum:abc-123"), {
    action: "sum",
    recordId: "abc-123",
  });
  assert.equal(parseCallbackPayload(""), null);
  assert.equal(parseCallbackPayload("x".repeat(200)), null);
  assert.equal(parseCallbackPayload("drop;table"), null);
  assert.equal(parseCallbackPayload("view:bad id"), null);
  assert.equal(parseCallbackPayload("unknown:abc"), null);
});

test("parseIntent recognises ask via /ask and ?", () => {
  assert.deepEqual(parseIntent(textMessage("/ask hello world")), {
    kind: "ask",
    question: "hello world",
  });
  assert.deepEqual(parseIntent(textMessage("? what is x")), {
    kind: "ask",
    question: "what is x",
  });
});

test("parseIntent recognises inspect and help", () => {
  assert.deepEqual(parseIntent(textMessage("/show abc-123")), {
    kind: "inspect",
    recordId: "abc-123",
  });
  assert.deepEqual(parseIntent(textMessage("/help")), { kind: "help" });
  assert.deepEqual(parseIntent(textMessage("/start")), { kind: "help" });
});

test("parseIntent recognises mode toggles", () => {
  assert.deepEqual(parseIntent(textMessage("/grounded")), {
    kind: "set-mode",
    mode: "grounded",
  });
  assert.deepEqual(parseIntent(textMessage("/assist")), {
    kind: "set-mode",
    mode: "assist",
  });
  assert.deepEqual(parseIntent(textMessage("/chat")), {
    kind: "set-mode",
    mode: "assist",
  });
  // Bare words without a slash are still captured as notes, not mode toggles.
  assert.deepEqual(parseIntent(textMessage("assist me please")), {
    kind: "capture",
  });
});

test("parseIntent recognises summarize by id, bare, and recent", () => {
  assert.deepEqual(parseIntent(textMessage("/summarize r1")), {
    kind: "summarize",
    recordId: "r1",
  });
  assert.deepEqual(parseIntent(textMessage("/summarize")), {
    kind: "summarize",
  });
  const recent = parseIntent(textMessage("summarize my recent notes"));
  assert.equal(recent.kind, "summarize");
  assert.deepEqual(
    recent.kind === "summarize" ? recent.recent?.sourceTypes : null,
    ["note"],
  );
  assert.deepEqual(parseIntent(textMessage("summarize this")), {
    kind: "summarize",
  });
});

test("summarizeRecords summarizes a record and reports an empty selection", async () => {
  const root = temporaryRoot();
  const note = addNote(root, { content: "a note worth summarizing" });
  const { provider } = fakeSynthesis("unused");
  const ok = await summarizeRecords(ownerChat(root), { recordId: note.id }, provider);
  assert.equal(ok.outcome, "summarized");
  assert.deepEqual(ok.recordIds, [note.id]);
  assert.match(ok.summary, /summary of 1/);

  const missing = await summarizeRecords(
    ownerChat(root),
    { recordId: "does-not-exist" },
    provider,
  );
  assert.equal(missing.outcome, "no-records");
});

test("summarizeRecords summarizes a recent set by type", async () => {
  const root = temporaryRoot();
  addNote(root, { content: "first recent note" });
  addNote(root, { content: "second recent note" });
  const { provider } = fakeSynthesis("unused");
  const out = await summarizeRecords(
    ownerChat(root),
    { recent: { sourceTypes: ["note"], limit: 5 } },
    provider,
  );
  assert.equal(out.outcome, "summarized");
  assert.equal(out.recordIds.length, 2);
});

test("parseIntent recognises recency phrases as recall", () => {
  for (const text of [
    "latest",
    "recent notes",
    "my last voice note",
    "what did I capture today",
    "/recent",
    "/latest",
  ]) {
    assert.equal(parseIntent(textMessage(text)).kind, "recall", text);
  }
});

test("only a whole listing or summary phrase is a fixed command", () => {
  const kindOf = (text: string): string => parseIntent(textMessage(text)).kind;
  for (const statement of [
    "My last day at work is 12 January",
    "Latest: the flight moved to 9:40",
    "recent events made us change the plan",
    "my recent notes are in the blue folder",
    "summarize our hotel options",
    "summarise what we said yesterday about the hotel",
    "summarize the voice notes about today's trip",
    "підсумок вчора був поганий",
    "підсумуй варіанти готелю сьогодні",
  ]) {
    assert.equal(kindOf(statement), "capture", statement);
  }
  for (const text of ["Recent.", "my recent notes", "latest documents", "What did I capture?"]) {
    assert.equal(kindOf(text), "recall", text);
  }
  for (const text of [
    "Summarize this week.",
    "summarise the latest transcript",
    "summarize my notes",
    "підсумуй цей тиждень",
    "дай підсумок за минулий тиждень",
  ]) {
    assert.equal(kindOf(text), "summarize", text);
  }
});

test("parseIntent maps voice phrasing to the audio source type", () => {
  const intent = parseIntent(textMessage("my last voice note"));
  assert.deepEqual(
    intent.kind === "recall" ? intent.sourceTypes : null,
    ["audio"],
  );
  const notes = parseIntent(textMessage("recent notes"));
  assert.deepEqual(
    notes.kind === "recall" ? notes.sourceTypes : null,
    ["note"],
  );
});

test("parseIntent still treats content questions as ask, not recall", () => {
  assert.equal(parseIntent(textMessage("?what is my blood pressure")).kind, "ask");
});

test("formatRecallReply lists records newest-first and handles empty", () => {
  assert.match(formatRecallReply([], "Europe/Kyiv").text, /didn't find|no records/i);
  const item: ChatListItem = {
    id: "r1",
    sourceType: "note",
    title: "Groceries",
    capturedAt: "2026-06-24T10:00:00.000Z",
    sourceReference: "sources/notes/r1.txt",
    state: "ready",
    sentAt: "2026-06-20T22:30:00.000Z",
  };
  const text = formatRecallReply([item], "Europe/Kyiv").text;
  assert.match(text, /r1/);
  assert.match(text, /Groceries/);
  assert.match(text, /2026-06-21 01:30/);
});

function knowledgeRecordFixture(text: string): KnowledgeRecord {
  return {
    id: "r1",
    sourceType: "note",
    title: "T",
    sourceReference: "sources/notes/r1.txt",
    capturedAt: "2026-06-24T10:00:00.000Z",
    state: "ready",
    normalizedText: text,
    provenance: { adapter: "telegram-note", byteLength: text.length, checksum: "c" },
    error: null,
  };
}

test("formatRecordView shows short content in full without truncation", () => {
  const out = formatRecordView(knowledgeRecordFixture("hello world"));
  assert.match(out, /r1/);
  assert.match(out, /hello world/);
  assert.doesNotMatch(out, /truncated/i);
});

test("formatRecordView bounds long content with a truncation marker", () => {
  const out = formatRecordView(knowledgeRecordFixture("x".repeat(5000)), 1000);
  assert.ok(out.length <= 1200);
  assert.match(out, /truncated/i);
});

test("parseIntent treats plain text as capture and empty ask as help", () => {
  assert.deepEqual(parseIntent(textMessage("just a note")), {
    kind: "capture",
  });
  assert.deepEqual(parseIntent(textMessage("/ask    ")), { kind: "help" });
});

test("parseIntent treats non-text messages as capture", () => {
  const voice: InboundMessage = {
    provider: "telegram",
    messageId: "2",
    workspace: { channel: "telegram", chatId: "100" },
    chatType: "private",
    addressed: true,
    senderId: "100",
    kind: "voice",
    attachment: { reference: "file-1" },
    timestamp: "2026-06-23T00:00:00.000Z",
    cursor: "2",
  };
  assert.deepEqual(parseIntent(voice), { kind: "capture" });
});

test("resolveTelegramConfig reads token and allowlist", () => {
  const config = resolveTelegramConfig({
    TELEGRAM_BOT_TOKEN: "123:abc",
    TELEGRAM_ALLOWED_CHAT_IDS: "100, 200 ,300",
  });
  assert.equal(config.botToken, "123:abc");
  assert.deepEqual([...config.allowedChatIds].sort(), ["100", "200", "300"]);
});

test("resolveTelegramConfig rejects missing token and empty allowlist", () => {
  assert.throws(
    () => resolveTelegramConfig({ TELEGRAM_ALLOWED_CHAT_IDS: "100" }),
    TelegramConfigError,
  );
  assert.throws(
    () =>
      resolveTelegramConfig({
        TELEGRAM_BOT_TOKEN: "123:abc",
        TELEGRAM_ALLOWED_CHAT_IDS: " , ",
      }),
    TelegramConfigError,
  );
});

test("resolveTelegramConfig reads an optional owner id and rejects a chat name", () => {
  const base = {
    TELEGRAM_BOT_TOKEN: "123:abc",
    TELEGRAM_ALLOWED_CHAT_IDS: "100",
  };
  assert.equal(resolveTelegramConfig(base).ownerId, undefined);
  assert.equal(
    resolveTelegramConfig({ ...base, TELEGRAM_OWNER_ID: " " }).ownerId,
    undefined,
  );
  assert.equal(
    resolveTelegramConfig({ ...base, TELEGRAM_OWNER_ID: " 100 " }).ownerId,
    "100",
  );
  // A group id would open the owner library to a shared chat.
  for (const value of ["-500", "@owner", "0", "1,2"]) {
    assert.throws(
      () => resolveTelegramConfig({ ...base, TELEGRAM_OWNER_ID: value }),
      TelegramConfigError,
    );
  }
});

test("resolveTelegramConfig reads the trusted people as alias and user id", () => {
  const base = { TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_OWNER_ID: "100" };
  assert.deepEqual([...resolveTelegramConfig(base).trustedPeople], []);
  const read = resolveTelegramConfig({
    ...base,
    TELEGRAM_TRUSTED_PEOPLE: " Wife : 222, дружина:222 ,,son:333",
  });
  assert.deepEqual(
    [...read.trustedPeople],
    [["wife", "222"], ["дружина", "222"], ["son", "333"]],
  );
  for (const value of [
    "222",
    "wife:",
    ":222",
    "wife:@wife",
    "wife:-500",
    "wife:222:333",
    "wife:222,Wife:333",
    "my wife:222",
    // Would make a refusal read as if it spoke about somebody else.
    "owner:222",
    "guest:222",
    // The owner's rights are not a trusted person's.
    "me:100",
  ]) {
    assert.throws(
      () => resolveTelegramConfig({ ...base, TELEGRAM_TRUSTED_PEOPLE: value }),
      (error: Error) =>
        error instanceof TelegramConfigError && !/333|100|500/.test(error.message),
      value,
    );
  }
});

test("resolveSynthesisConfig applies defaults and honours overrides", () => {
  const defaults = resolveSynthesisConfig({});
  assert.equal(defaults.ollamaHost, defaultOllamaHost);
  assert.equal(defaults.model, defaultSynthesisModel);
  const overridden = resolveSynthesisConfig({
    OLLAMA_HOST: "http://10.0.0.1:1234",
    PAIOS_SYNTHESIS_MODEL: "mistral",
  });
  assert.equal(overridden.ollamaHost, "http://10.0.0.1:1234");
  assert.equal(overridden.model, "mistral");
});

const allowed = new Set(["100"]);

test("normalizeUpdate maps text, voice, audio, and document", () => {
  const text = normalizeUpdate(textUpdate(5, 100, "hi"), allowed);
  assert.equal(text?.kind, "text");
  assert.equal(text?.text, "hi");
  assert.equal(text?.workspace.chatId, "100");
  assert.equal(text?.cursor, "5");

  const voice = normalizeUpdate(
    {
      update_id: 6,
      message: {
        message_id: 60,
        chat: { id: 100, type: "private" },
        from: { id: 100 },
        date: 1,
        voice: { file_id: "vf", file_unique_id: "vu", mime_type: "audio/ogg" },
      },
    },
    allowed,
  );
  assert.equal(voice?.kind, "voice");
  assert.equal(voice?.attachment?.reference, "vf");
  assert.equal(voice?.attachment?.uniqueReference, "vu");

  const doc = normalizeUpdate(
    {
      update_id: 7,
      message: {
        message_id: 70,
        chat: { id: 100, type: "private" },
        from: { id: 100 },
        date: 1,
        document: {
          file_id: "df",
          file_unique_id: "du",
          file_name: "note.md",
          mime_type: "text/markdown",
        },
      },
    },
    allowed,
  );
  assert.equal(doc?.kind, "document");
  assert.equal(doc?.attachment?.originalName, "note.md");
});

test("normalizeUpdate sets a forum thread workspace", () => {
  const message = normalizeUpdate(
    {
      update_id: 8,
      message: {
        message_id: 80,
        chat: { id: 100, type: "supergroup" },
        from: { id: 100 },
        date: 1,
        is_topic_message: true,
        message_thread_id: 42,
        text: "in topic",
      },
    },
    allowed,
  );
  assert.equal(message?.workspace.threadId, "42");
});

test("normalizeUpdate drops unlisted identities and non-messages", () => {
  assert.equal(normalizeUpdate(textUpdate(9, 999, "blocked"), allowed), null);
  assert.equal(normalizeUpdate({ update_id: 10 }, allowed), null);
});

test("normalizeUpdate marks unhandled content unsupported", () => {
  const sticker = normalizeUpdate(
    {
      update_id: 11,
      message: {
        message_id: 110,
        chat: { id: 100, type: "private" },
        from: { id: 100 },
        date: 1,
        sticker: { file_id: "sf" },
      },
    },
    allowed,
  );
  assert.equal(sticker?.kind, "unsupported");
});

test("sendReply attaches an inline keyboard when actions are present", async () => {
  const bodies: string[] = [];
  const fetch: FetchLike = (_url, init) => {
    if (init?.body !== undefined) {
      bodies.push(textBody(init));
    }
    return Promise.resolve(jsonResponse({ ok: true }));
  };
  const provider = createTelegramProvider({
    config: { botToken: "t", allowedChatIds: allowed },
    cursorStore: memoryCursorStore(null),
    fetch,
  });
  await provider.sendReply({
    workspace: { channel: "telegram", chatId: "100" },
    text: "hi",
    actions: [{ label: "👁 View", payload: "view:r1" }],
  });
  const body = JSON.parse(bodies[0] ?? "{}") as {
    reply_markup: {
      inline_keyboard: { text: string; callback_data: string }[][];
    };
  };
  const button = body.reply_markup.inline_keyboard[0]?.[0];
  assert.equal(button?.callback_data, "view:r1");
  assert.equal(button?.text, "👁 View");
});

test("poll normalizes a callback_query from an allowlisted user", async () => {
  const { fetch } = scriptedFetch([
    {
      match: "/getUpdates",
      respond: () =>
        jsonResponse({ ok: true, result: [callbackUpdate(20, 100, "view:r1")] }),
    },
  ]);
  const provider = createTelegramProvider({
    config: { botToken: "t", allowedChatIds: allowed },
    cursorStore: memoryCursorStore(null),
    fetch,
  });
  const messages = await provider.poll(0);
  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.kind, "callback");
  assert.equal(messages[0]?.callback?.payload, "view:r1");
  assert.equal(messages[0]?.callback?.callbackId, "cb-20");
  assert.equal(messages[0]?.workspace.chatId, "100");
});

test("poll drops a callback_query from a non-allowlisted user", async () => {
  const { fetch } = scriptedFetch([
    {
      match: "/getUpdates",
      respond: () =>
        jsonResponse({ ok: true, result: [callbackUpdate(21, 999, "view:r1")] }),
    },
  ]);
  const provider = createTelegramProvider({
    config: { botToken: "t", allowedChatIds: allowed },
    cursorStore: memoryCursorStore(null),
    fetch,
  });
  assert.equal((await provider.poll(0)).length, 0);
});

test("answerCallback posts to answerCallbackQuery", async () => {
  const { fetch, calls } = scriptedFetch([
    { match: "/answerCallbackQuery", respond: () => jsonResponse({ ok: true }) },
  ]);
  const provider = createTelegramProvider({
    config: { botToken: "t", allowedChatIds: allowed },
    cursorStore: memoryCursorStore(null),
    fetch,
  });
  await provider.answerCallback?.("cb-20");
  assert.ok(calls.some((url) => url.includes("/answerCallbackQuery")));
});

test("provider polls with the stored offset and filters the allowlist", async () => {
  const { fetch, calls } = scriptedFetch([
    {
      match: "/getUpdates",
      respond: () =>
        jsonResponse({
          ok: true,
          result: [textUpdate(12, 100, "ok"), textUpdate(13, 999, "blocked")],
        }),
    },
  ]);
  const provider = createTelegramProvider({
    config: { botToken: "t", allowedChatIds: allowed },
    cursorStore: memoryCursorStore("13"),
    fetch,
  });
  const messages = await provider.poll(0);
  assert.equal(messages.length, 1);
  const [message] = messages;
  assert.equal(message?.kind === "text" ? message.text : undefined, "ok");
  assert.ok(calls.some((url) => url.includes("offset=13")));
});

test("provider acknowledge advances the stored offset", async () => {
  const store = memoryCursorStore(null);
  const { fetch, calls } = scriptedFetch([
    { match: "/getUpdates", respond: () => jsonResponse({ ok: true, result: [] }) },
  ]);
  const provider = createTelegramProvider({
    config: { botToken: "t", allowedChatIds: allowed },
    cursorStore: store,
    fetch,
  });
  await provider.acknowledge("12");
  assert.equal(store.read(), "13");
  await provider.poll(0);
  assert.ok(calls.some((url) => url.includes("offset=13")));
});

test("provider downloads an attachment by resolving its file path", async () => {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const { fetch } = scriptedFetch([
    {
      match: "/getFile",
      respond: () =>
        jsonResponse({ ok: true, result: { file_path: "voice/f.oga" } }),
    },
    { match: "/file/bot", respond: () => jsonResponse({}, { bytes }) },
  ]);
  const provider = createTelegramProvider({
    config: { botToken: "secret-token", allowedChatIds: allowed },
    cursorStore: memoryCursorStore(null),
    fetch,
  });
  const downloaded = await provider.downloadAttachment({ reference: "fid" });
  assert.deepEqual([...downloaded], [1, 2, 3, 4]);
});

test("answerQuestion synthesises from a matching local record", async () => {
  const root = temporaryRoot();
  const note = addNote(root, {
    content: "The spare key is under the blue flowerpot.",
  });
  const { provider, requests } = fakeSynthesis("It is under the blue flowerpot.");
  const result = await answerQuestion(ownerChat(root), "where is the spare key", provider);
  assert.equal(result.outcome, "answered");
  assert.equal(requests.length, 1);
  assert.ok(result.citations.some((c) => c.recordId === note.id));
  assert.match(formatAnswerReply(result), /flowerpot/);
  assert.match(formatAnswerReply(result), /Sources:/);
});

test("answerQuestion reports no-sources without calling the model", async () => {
  const root = temporaryRoot();
  addNote(root, { content: "totally unrelated content about gardening" });
  const { provider, requests } = fakeSynthesis("should not be used");
  const result = await answerQuestion(ownerChat(root), "quantum chromodynamics", provider);
  assert.equal(result.outcome, "no-sources");
  assert.equal(requests.length, 0);
  assert.match(formatAnswerReply(result), /couldn't find|could not find/i);
});

test("captureMessage stores a text note with Telegram provenance", async () => {
  const root = temporaryRoot();
  const result = await captureMessage(
    inboundFor("text", { text: "buy oat milk" }),
    { dataRoot: root, tempRoot: join(root, "tmp"), provider: downloadProvider(new Uint8Array()) },
  );
  assert.equal(result.status, "captured");
  const record = getRecord(root, result.recordId ?? "");
  assert.equal(record?.sourceType, "note");
  assert.equal(record?.provenance.adapter, "telegram-note");
  assert.deepEqual(record?.provenance.externalReference, {
    channel: "telegram",
    chatId: "100",
    messageId: "55",
  });
});

test("captureMessage imports a supported document and refuses an unsupported one", async () => {
  const root = temporaryRoot();
  const md = await captureMessage(
    inboundFor("document", {
      attachment: { reference: "f1", originalName: "plan.md" },
    }),
    {
      dataRoot: root,
      tempRoot: join(root, "tmp"),
      provider: downloadProvider(Buffer.from("# Plan\nship it\n")),
    },
  );
  assert.equal(md.status, "captured");
  assert.equal(getRecord(root, md.recordId ?? "")?.sourceType, "managed-file");

  const bin = await captureMessage(
    inboundFor("document", {
      attachment: { reference: "f2", originalName: "blob.bin" },
    }),
    {
      dataRoot: root,
      tempRoot: join(root, "tmp"),
      provider: downloadProvider(Buffer.from([0, 1, 2, 3])),
    },
  );
  assert.equal(bin.status, "refused");
  assert.equal(bin.recordId, undefined);
});

test("captureMessage reports a duplicate text capture", async () => {
  const root = temporaryRoot();
  const deps = {
    dataRoot: root,
    tempRoot: join(root, "tmp"),
    provider: downloadProvider(new Uint8Array()),
  };
  await captureMessage(inboundFor("text", { text: "same body" }), deps);
  const second = await captureMessage(
    inboundFor("text", { text: "same body", cursor: "56" }),
    deps,
  );
  assert.equal(second.status, "duplicate");
});

test("captureMessage transcribes a voice note so its transcript is searchable", async () => {
  const root = temporaryRoot();
  const result = await captureMessage(
    inboundFor("voice", { attachment: { reference: "vf" } }),
    {
      dataRoot: root,
      tempRoot: join(root, "tmp"),
      provider: downloadProvider(wavBytes()),
      transcription: inlineTranscription(
        root,
        fakeAudioOptions(root, "remember the umbrella"),
      ),
    },
  );
  assert.equal(result.status, "captured");
  const record = getRecord(root, result.recordId ?? "");
  assert.equal(record?.sourceType, "audio");
  assert.equal(record?.state, "ready");
  const hits = searchRecords(root, '"umbrella"');
  assert.ok(hits.some((hit) => hit.recordId === result.recordId));
});

function assistantDeps(
  root: string,
  provider: MessagingProvider,
  synthesis: AnswerSynthesisProvider,
): AssistantDeps {
  return {
    dataRoot: root,
    tempRoot: join(root, "tmp"),
    provider,
    models: onlyLocal(synthesis),
    memory: createChatMemory(root),
    people: createPeople(root, { ownerId: "100" }),
    chats: createChatRegistry(root),
    sleep: () => Promise.resolve(),
  };
}

test("runAssistantOnce captures a text note, replies, and acknowledges", async () => {
  const root = temporaryRoot();
  const message = inboundFor("text", { text: "pick up parcel", cursor: "70" });
  const provider = new FakeAssistantProvider([message]);
  const { provider: synthesis } = fakeSynthesis("unused");
  const count = await runAssistantOnce(assistantDeps(root, provider, synthesis));
  assert.equal(count, 1);
  assert.match(provider.sent[0]?.text ?? "", /Captured note/);
  assert.deepEqual(provider.acked, ["70"]);
  assert.equal(searchRecords(root, '"parcel"').length, 1);
});

test("help reply documents the Phase 3 capabilities", async () => {
  const root = temporaryRoot();
  const { provider: synthesis } = fakeSynthesis("unused");
  const reply = await processMessage(
    inboundFor("text", { text: "/help" }),
    assistantDeps(root, new FakeAssistantProvider([]), synthesis),
  );
  for (const fragment of [
    "recent",
    "/show",
    "/summarize",
    "/assist",
    "/grounded",
    "View",
  ]) {
    assert.match(reply.text, new RegExp(fragment.replace("/", "\\/")), fragment);
  }
});

test("processMessage answers a question citing a seeded record", async () => {
  const root = temporaryRoot();
  const note = addNote(root, { content: "The router password is hunter2." });
  const { provider: synthesis } = fakeSynthesis("It is hunter2.");
  const reply = await processMessage(
    inboundFor("text", { text: "/ask what is the router password" }),
    assistantDeps(root, new FakeAssistantProvider([]), synthesis),
  );
  assert.match(reply.text, /hunter2/);
  assert.match(reply.text, new RegExp(note.id));
});

test("processMessage shows an inspected record and reports missing ones", async () => {
  const root = temporaryRoot();
  const note = addNote(root, { content: "inspect me" });
  const { provider: synthesis } = fakeSynthesis("unused");
  const deps = assistantDeps(root, new FakeAssistantProvider([]), synthesis);
  const found = await processMessage(
    inboundFor("text", { text: `/show ${note.id}` }),
    deps,
  );
  assert.match(found.text, new RegExp(note.id));
  assert.match(found.text, /State: ready/);
  assert.match(found.text, /inspect me/);
  const missing = await processMessage(
    inboundFor("text", { text: "/show does-not-exist" }),
    deps,
  );
  assert.match(missing.text, /not found/i);
});

test("processMessage set-mode persists per workspace and labels assist replies", async () => {
  const root = temporaryRoot();
  const store = createDialogueStore();
  const { provider: synthesis } = fakeSynthesis("unused");
  const deps: AssistantDeps = {
    ...assistantDeps(root, new FakeAssistantProvider([]), synthesis),
    dialogue: store,
  };
  const toggled = await processMessage(
    inboundFor("text", { text: "/assist" }),
    deps,
  );
  assert.match(toggled.text, /assist mode/i);
  assert.equal(store.getMode("telegram:100"), "assist");
  const chatted = await processMessage(
    inboundFor("text", { text: "brainstorm a name" }),
    deps,
  );
  assert.match(chatted.text, /^\[assist\]/);
});

test("processMessage capture confirmation carries view/summarize actions", async () => {
  const root = temporaryRoot();
  const { provider: synthesis } = fakeSynthesis("unused");
  const deps = assistantDeps(root, new FakeAssistantProvider([]), synthesis);
  const reply = await processMessage(
    inboundFor("text", { text: "buy oat milk" }),
    deps,
  );
  assert.match(reply.text, /Captured note/);
  assert.equal(reply.actions?.length, 2);
  assert.match(reply.actions?.[0]?.payload ?? "", /^view:/);
  assert.match(reply.actions?.[1]?.payload ?? "", /^sum:/);
});

test("processMessage handles a view callback and acknowledges the tap", async () => {
  const root = temporaryRoot();
  const note = addNote(root, { content: "callback target content" });
  const acked: string[] = [];
  const provider: MessagingProvider = {
    maxReplyLength: 4_096,
    poll: () => Promise.resolve([]),
    sendReply: () => Promise.resolve(),
    sendFile: () => Promise.resolve(),
    downloadAttachment: () => Promise.resolve(new Uint8Array()),
    acknowledge: () => Promise.resolve(),
    leaveChat: () => Promise.resolve(),
    ...unknownMembers,
    answerCallback: (id) => {
      acked.push(id);
      return Promise.resolve();
    },
  };
  const { provider: synthesis } = fakeSynthesis("unused");
  const reply = await processMessage(
    inboundFor("callback", {
      callback: { payload: `view:${note.id}`, callbackId: "cb-1" },
    }),
    assistantDeps(root, provider, synthesis),
  );
  assert.match(reply.text, /callback target content/);
  assert.deepEqual(acked, ["cb-1"]);
});

test("processMessage recall lists records with an action on the latest", async () => {
  const root = temporaryRoot();
  addNote(
    root,
    { content: "first" },
    { adapter: "telegram-note", externalReference: { channel: "telegram", chatId: "100", messageId: "1" } },
  );
  const second = addNote(
    root,
    { content: "second" },
    { adapter: "telegram-note", externalReference: { channel: "telegram", chatId: "100", messageId: "2" } },
  );
  const { provider: synthesis } = fakeSynthesis("unused");
  const reply = await processMessage(
    inboundFor("text", { text: "recent" }),
    assistantDeps(root, new FakeAssistantProvider([]), synthesis),
  );
  assert.match(reply.text, new RegExp(second.id));
  assert.match(reply.actions?.[0]?.payload ?? "", new RegExp(`view:${second.id}`));
});

test("a failed capture is reported and still acknowledged (no silent drop)", async () => {
  const root = temporaryRoot();
  const message = inboundFor("voice", {
    attachment: { reference: "vf" },
    cursor: "71",
  });
  const provider = new FakeAssistantProvider([message]);
  provider.downloadShouldThrow = true;
  const { provider: synthesis } = fakeSynthesis("unused");
  await runAssistantOnce(assistantDeps(root, provider, synthesis));
  assert.match(provider.sent[0]?.text ?? "", /failed|went wrong/i);
  assert.deepEqual(provider.acked, ["71"]);
});

test("an unacknowledged message is redelivered without duplicating the record", async () => {
  const root = temporaryRoot();
  const message = inboundFor("text", { text: "redelivered note", cursor: "72" });
  const provider = new FakeAssistantProvider([message]);
  const { provider: synthesis } = fakeSynthesis("unused");
  const deps = assistantDeps(root, provider, synthesis);

  provider.ackShouldThrow = true;
  await assert.rejects(runAssistantOnce(deps));
  assert.equal(searchRecords(root, '"redelivered"').length, 1);
  assert.equal(provider.sent.length, 0);

  provider.ackShouldThrow = false;
  await runAssistantOnce(deps);
  assert.deepEqual(provider.acked, ["72"]);
  // Committed once and answered once, as if it had come only once.
  assert.equal(searchRecords(root, '"redelivered"').length, 1);
  assert.equal(provider.sent.length, 1);
  assert.match(provider.sent[0]?.text ?? "", /Captured note/);
});

test("a command-looking message is captured as a note, not executed", async () => {
  const root = temporaryRoot();
  const message = inboundFor("text", {
    text: "/delete all my records",
    cursor: "73",
  });
  const provider = new FakeAssistantProvider([message]);
  const { provider: synthesis } = fakeSynthesis("unused");
  await runAssistantOnce(assistantDeps(root, provider, synthesis));
  assert.match(provider.sent[0]?.text ?? "", /Captured note/);
  const hits = searchRecords(root, '"delete"');
  assert.equal(hits.length, 1);
});

test("runAssistant stops when the control predicate is set", async () => {
  const root = temporaryRoot();
  const provider = new FakeAssistantProvider([]);
  const { provider: synthesis } = fakeSynthesis("unused");
  let ticks = 0;
  await runAssistant(assistantDeps(root, provider, synthesis), {
    stop: () => {
      ticks += 1;
      return ticks > 2;
    },
  });
  assert.ok(ticks >= 2);
});

test("runAssistant tells when the connection is lost and when it is back", async () => {
  const root = temporaryRoot();
  const { provider: synthesis } = fakeSynthesis("unused");
  const waits: number[] = [];
  class UnsteadyProvider extends FakeAssistantProvider {
    override poll(seconds = -1): Promise<InboundUpdate[]> {
      waits.push(seconds);
      return waits.length === 2
        ? Promise.reject(new Error("network down"))
        : super.poll();
    }
  }
  const bot: boolean[] = [];
  await runAssistant(
    {
      ...assistantDeps(root, new UnsteadyProvider([]), synthesis),
      pollTimeoutSeconds: 20,
      health: (part, isWell) => {
        if (part === "bot") {
          bot.push(isWell);
        }
      },
    },
    { stop: () => waits.length === 3 },
  );
  assert.deepEqual(bot, [true, false, true]);
  // Without a connection, a poll must tell at once instead of waiting for a message.
  assert.deepEqual(waits, [0, 20, 0]);
});

test("collectTelegramDiagnostics reports ready when token, allowlist, and model are present", async () => {
  const { fetch } = scriptedFetch([
    {
      match: "/api/tags",
      respond: () =>
        jsonResponse({ models: [{ name: "llama3.1:8b" }, { name: "other" }] }),
    },
  ]);
  const result = await collectTelegramDiagnostics(
    {
      TELEGRAM_BOT_TOKEN: "123:abc",
      TELEGRAM_ALLOWED_CHAT_IDS: "100",
    },
    fetch,
  );
  assert.equal(result.tokenConfigured, true);
  assert.equal(result.allowlistCount, 1);
  assert.equal(result.ollamaReachable, true);
  assert.equal(result.modelPresent, true);
  assert.equal(result.ready, true);
});

test("collectTelegramDiagnostics is not ready without a token or a pulled model", async () => {
  const { fetch } = scriptedFetch([
    { match: "/api/tags", respond: () => jsonResponse({ models: [] }) },
  ]);
  const noToken = await collectTelegramDiagnostics({}, fetch);
  assert.equal(noToken.tokenConfigured, false);
  assert.equal(noToken.ready, false);

  const noModel = await collectTelegramDiagnostics(
    { TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_ALLOWED_CHAT_IDS: "100" },
    fetch,
  );
  assert.equal(noModel.ollamaReachable, true);
  assert.equal(noModel.modelPresent, false);
  assert.equal(noModel.ready, false);

  // A missing owner is reported, because it hides the owner library.
  assert.ok(noModel.summary.some((line) => line.includes("TELEGRAM_OWNER_ID")));

  // No secret value leaks into the human-readable summary.
  assert.ok(noModel.summary.every((line) => !line.includes("123:abc")));
});

test("a local model named without a tag is the one Ollama lists as latest", async () => {
  const diagnose = (model: string, ...pulled: string[]): Promise<TelegramDoctorResult> =>
    collectTelegramDiagnostics(
      {
        TELEGRAM_BOT_TOKEN: "123:abc",
        TELEGRAM_ALLOWED_CHAT_IDS: "100",
        PAIOS_SYNTHESIS_MODEL: model,
      },
      scriptedFetch([
        {
          match: "/api/tags",
          respond: () => jsonResponse({ models: pulled.map((name) => ({ name })) }),
        },
      ]).fetch,
    );
  assert.deepEqual((await diagnose("mistral", "mistral:latest")).problems, []);
  assert.deepEqual((await diagnose("host:5000/me/own", "host:5000/me/own:latest")).problems, []);
  // Another tag of the same model is another model.
  assert.equal((await diagnose("mistral", "mistral:7b")).modelPresent, false);
  assert.equal((await diagnose("mistral:7b", "mistral:latest")).modelPresent, false);
});

test("resolveTimeZone uses the setting, else the system zone, and refuses a wrong name", () => {
  assert.equal(resolveTimeZone({ PAIOS_TIME_ZONE: " Europe/Kyiv " }), "Europe/Kyiv");
  const system = Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.equal(resolveTimeZone({}), system);
  assert.equal(resolveTimeZone({ PAIOS_TIME_ZONE: "" }), system);
  assert.throws(
    () => resolveTimeZone({ PAIOS_TIME_ZONE: "Europe/Atlantis" }),
    /PAIOS_TIME_ZONE/,
  );
});

test("collectTelegramDiagnostics shows the time zone and refuses a wrong one", async () => {
  const diagnose = (
    zone: string,
  ): ReturnType<typeof collectTelegramDiagnostics> =>
    collectTelegramDiagnostics(
      {
        TELEGRAM_BOT_TOKEN: "123:abc",
        TELEGRAM_OWNER_ID: "100",
        PAIOS_TIME_ZONE: zone,
      },
      scriptedFetch([
        {
          match: "/api/tags",
          respond: () => jsonResponse({ models: [{ name: "llama3.1:8b" }] }),
        },
      ]).fetch,
    );
  const good = await diagnose("Europe/Kyiv");
  assert.equal(good.ready, true);
  assert.ok(good.summary.includes("Time zone: Europe/Kyiv"));
  const bad = await diagnose("Europe/Atlantis");
  assert.equal(bad.ready, false);
  assert.ok(bad.summary.some((line) => line.startsWith("Problem: PAIOS_TIME_ZONE")));
});

test("collectTelegramDiagnostics names the setting that is wrong", async () => {
  const { fetch } = scriptedFetch([
    { match: "/api/tags", respond: () => jsonResponse({ models: [] }) },
  ]);
  const badOwner = await collectTelegramDiagnostics(
    {
      TELEGRAM_BOT_TOKEN: "123:abc",
      TELEGRAM_ALLOWED_CHAT_IDS: "100",
      TELEGRAM_OWNER_ID: "-500",
    },
    fetch,
  );
  assert.equal(badOwner.ready, false);
  assert.ok(
    badOwner.summary.includes(
      "Problem: TELEGRAM_OWNER_ID must be one numeric Telegram user id.",
    ),
  );
  assert.ok(badOwner.summary.every((line) => !line.includes("123:abc")));
  // The token is fine and must not be blamed.
  assert.ok(badOwner.summary.every((line) => !line.includes("BOT_TOKEN")));
});

test("collectTelegramDiagnostics is not ready while the machine has a problem", async () => {
  const environment = {
    TELEGRAM_BOT_TOKEN: "123:abc",
    TELEGRAM_OWNER_ID: "100",
    PAIOS_TIME_ZONE: "Europe/Kyiv",
  };
  const { fetch } = scriptedFetch([
    {
      match: "/api/tags",
      respond: () => jsonResponse({ models: [{ name: "llama3.1:8b" }] }),
    },
  ]);
  const machine = {
    problems: ["The disk is full."],
    notices: ["Voice messages: not transcribed"],
    summary: ["Charts: ready"],
  };
  const result = await collectTelegramDiagnostics(environment, fetch, machine);
  assert.equal(result.ready, false);
  assert.deepEqual(result.problems, ["The disk is full."]);
  assert.ok(result.summary.includes("Problem: The disk is full."));
  assert.ok(result.summary.includes("Charts: ready"));
  assert.ok(result.summary.includes("Voice messages: not transcribed"));
  assert.equal(result.summary.at(-1), "Assistant: not ready");
});
