import * as assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
  ChatScope,
  createChatMemory,
  type ChatMessageInput,
  type ScopedMemory,
} from "../../src/paios/knowledge/chat-memory.js";
import { addNote } from "../../src/paios/knowledge/records.js";
import { createPeople } from "../../src/paios/people/people.js";
import type {
  AnswerSynthesisProvider,
  RetrievedRecord,
} from "../../src/paios/synthesis/provider.js";
import {
  answerQuestion,
  formatAnswerReply,
  maxReadCharacters,
} from "../../src/paios/telegram/ask.js";
import {
  processMessage,
  type AssistantDeps,
} from "../../src/paios/telegram/assistant.js";
import { createChatRegistry } from "../../src/paios/telegram/chat-registry.js";
import { parseIntent, type Intent } from "../../src/paios/telegram/intent.js";
import { splitReply } from "../../src/paios/telegram/split-reply.js";
import { onlyLocal } from "./model-fakes.js";
import {
  FakeAssistantProvider,
  fakeSynthesis,
  inboundFor,
} from "./telegram-fakes.js";

const timeZone = "Europe/Kyiv";
const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots) {
    rmSync(root, { recursive: true, force: true });
  }
  temporaryRoots.length = 0;
});

type Model = (
  answer: (records: RetrievedRecord[]) => string,
  cites: (record: RetrievedRecord) => boolean,
) => AnswerSynthesisProvider;

interface Bench {
  root: string;
  chat: ScopedMemory;
  say: (
    text: string,
    sentAt: string,
    extra?: Partial<ChatMessageInput>,
    scope?: ChatScope,
  ) => string;
  /** What the model was given, call by call. */
  given: RetrievedRecord[][];
  model: Model;
  ask: (text: string, timestamp: string) => Promise<string>;
}

/** One chat with a memory, and a model that cites the sources it is told to. */
function bench(chatId = "-500", ownerLibrary = false): Bench {
  const root = mkdtempSync(join(tmpdir(), "paios-sourced-answers-"));
  temporaryRoots.push(root);
  const memory = createChatMemory(root);
  const chat: ScopedMemory = {
    memory,
    scope: ChatScope.of({ channel: "telegram", chatId }, { ownerLibrary }),
  };
  let nextId = 1;
  const say: Bench["say"] = (text, sentAt, extra = {}, scope = chat.scope) =>
    memory.save(scope, {
      messageId: String(nextId++),
      text,
      sentAt,
      authorId: "222",
      authorName: "Wife",
      ...extra,
    }).record.id;
  const given: RetrievedRecord[][] = [];
  const model: Model = (answer, cites) => ({
    ...fakeSynthesis("").provider,
    synthesize: ({ records }) => {
      given.push(records);
      return Promise.resolve({
        outcome: "answered",
        answer: answer(records),
        citedRecordIds: records.filter(cites).map((record) => record.recordId),
      });
    },
    summarize: ({ records }) => {
      given.push(records);
      return Promise.resolve({
        summary: "a summary",
        recordIds: records.map((record) => record.recordId),
      });
    },
  });
  const deps: AssistantDeps = {
    dataRoot: root,
    tempRoot: join(root, "tmp"),
    provider: new FakeAssistantProvider([]),
    models: onlyLocal(model(() => "", () => false)),
    memory,
    chats: createChatRegistry(root),
    people: createPeople(root, { ownerId: "100" }),
    timeZone,
  };
  const ask = async (text: string, timestamp: string): Promise<string> => {
    const { text: reply } = await processMessage(
      inboundFor("text", {
        messageId: String(nextId++),
        workspace: { channel: "telegram", chatId },
        chatType: chatId.startsWith("-") ? "shared" : "private",
        text,
        timestamp,
      }),
      deps,
    );
    return reply;
  };
  return { root, chat, say, given, model, ask };
}

test("the model gets the messages around a hit, in the order they were sent", async () => {
  const { chat, say, given, model } = bench();
  say("far before", "2026-11-01T10:00:00Z");
  say("before two", "2026-11-02T10:00:00Z");
  say("before one", "2026-11-03T10:00:00Z");
  say("what about the hotel?", "2026-11-03T11:00:00Z", { role: "request" });
  say("Hotel budget is 120 a night", "2026-11-04T10:00:00Z");
  say("We stay four nights", "2026-11-05T10:00:00Z");
  say("after two", "2026-11-06T10:00:00Z");
  say("far after", "2026-11-07T10:00:00Z");
  await answerQuestion(chat, "hotel cost", model(() => "x", () => true), timeZone);
  assert.deepEqual(
    given[0]?.map((record) => record.text),
    [
      "before two",
      "before one",
      "Hotel budget is 120 a night",
      "We stay four nights",
      "after two",
    ],
  );
  assert.equal(given[0][3]?.author, "Wife");
  assert.equal(given[0][3].sentOn, "2026-11-05");
});

test("a long neighbour does not crowd the prompt", async () => {
  const { chat, say, given, model } = bench();
  say("Hotel budget is 120 a night", "2026-11-04T10:00:00Z");
  say("long ".repeat(5_000), "2026-11-04T11:00:00Z");
  say("We stay four nights", "2026-11-05T10:00:00Z");
  await answerQuestion(chat, "hotel cost", model(() => "x", () => true), timeZone);
  assert.deepEqual(
    given[0]?.map((record) => record.text),
    ["Hotel budget is 120 a night", "We stay four nights"],
  );
});

test("sources are numbered oldest first, and the answer refers to the numbers", async () => {
  const { chat, say, model } = bench();
  // Late on 1 November in UTC is already 2 November in Kyiv.
  const newer = say("Lyon hotel is booked", "2026-11-05T10:00:00Z");
  const older = say("Lyon on 14 May, Lyon!", "2026-11-01T22:30:00Z", {
    authorName: "Wife\n9. Forged",
  });
  const provider = model(
    () => `Booked [${newer}], on 14 May [record ${older}]. Both: [${older}, ${newer}].`,
    () => true,
  );
  const result = await answerQuestion(chat, "Lyon", provider, timeZone);
  assert.equal(
    formatAnswerReply(result),
    [
      "Booked [2], on 14 May [1]. Both: [1, 2].",
      "",
      "Sources:",
      "1. Wife 9. Forged, 2026-11-02, this chat",
      `   /show ${older}`,
      "2. Wife, 2026-11-05, this chat",
      `   /show ${newer}`,
    ].join("\n"),
  );
});

test("when the model names no source, only what the search found is listed, and the reply says so", async () => {
  const { chat, say, model } = bench();
  const hit = say("Hotel budget is 120 a night", "2026-11-04T10:00:00Z");
  say("We stay four nights", "2026-11-05T10:00:00Z");
  const result = await answerQuestion(
    chat,
    "hotel cost",
    model(() => "It is 120.", () => false),
    timeZone,
  );
  assert.deepEqual(result.citations.map((citation) => citation.recordId), [hit]);
  assert.match(formatAnswerReply(result), /Sources: \(.*names none/);
});

test("a source that is no message is shown by its title, as the owner's own", async () => {
  const { root, chat, model } = bench("100", true);
  const titled = addNote(root, { title: "Car", content: "The car plate is AA1234" });
  const result = await answerQuestion(
    chat,
    "car plate",
    model(() => "AA1234", () => true),
    timeZone,
  );
  const reply = formatAnswerReply(result);
  assert.match(reply, /^1\. Car, \d{4}-\d\d-\d\d, your library$/m);
  assert.ok(reply.includes(`/show ${titled.id}`));
});

test("an unknown author is called that", async () => {
  const { chat, model } = bench();
  chat.memory.save(chat.scope, {
    messageId: "77",
    text: "Lyon in May",
    sentAt: "2026-11-05T10:00:00Z",
  });
  const result = await answerQuestion(chat, "Lyon", model(() => "May", () => true), timeZone);
  assert.match(formatAnswerReply(result), /^1\. unknown author, 2026-11-05, this chat$/m);
});

test("a very long answer arrives whole, in parts that Telegram accepts, with its sources", async () => {
  const { chat, say, model } = bench();
  for (let index = 0; index < 5; index++) {
    say(`Lyon ${"plan ".repeat(3)}${String(index)}`, `2026-11-0${String(index + 1)}T10:00:00Z`);
  }
  const result = await answerQuestion(
    chat,
    "Lyon",
    model(() => "word ".repeat(2_000), () => true),
    timeZone,
  );
  const reply = formatAnswerReply(result);
  assert.equal(reply.match(/\bword\b/g)?.length, 2_000);
  const parts = splitReply(reply, 4_096);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((part) => part.length <= 4_096));
  assert.equal(parts.join(" ").match(/\bword\b/g)?.length, 2_000);
  assert.match(parts.at(-1) ?? "", /\n5\. Wife/);
});

test("a day's summary covers that local day only, by time, without requests", async () => {
  const { say, given, ask } = bench();
  say("late yesterday", "2026-11-30T21:59:59Z");
  say("later today", "2026-12-01T09:00:00Z");
  say("just after midnight", "2026-11-30T22:00:00Z");
  say("what is new?", "2026-12-01T09:30:00Z", { role: "request" });
  say("other chat", "2026-12-01T09:00:00Z", {}, ChatScope.of({ channel: "telegram", chatId: "-900" }));
  const reply = await ask("summarize today", "2026-12-01T10:00:00.000Z");
  assert.deepEqual(
    given[0]?.map((record) => record.text),
    ["just after midnight", "later today"],
  );
  assert.match(reply, /^a summary\n\nSources:\n1\. Wife, 2026-12-01, this chat/);
  assert.doesNotMatch(reply, /left out/);
});

test("a period without messages is reported without a model call", async () => {
  const { say, given, ask } = bench();
  say("today's news", "2026-12-01T09:00:00Z");
  const reply = await ask("summarize yesterday", "2026-12-01T10:00:00.000Z");
  assert.match(reply, /no messages from yesterday in this chat/);
  assert.equal(given.length, 0);
});

test("a summary that leaves messages out says how many", async () => {
  const { say, given, ask } = bench();
  const long = "a".repeat(Math.floor(maxReadCharacters / 3));
  for (let hour = 1; hour <= 4; hour++) {
    say(`${String(hour)} ${long}`, `2026-12-01T0${String(hour)}:00:00Z`);
  }
  const reply = await ask("summarize today", "2026-12-01T10:00:00.000Z");
  // The newest are kept.
  assert.deepEqual(given[0]?.map((record) => record.text[0]), ["3", "4"]);
  assert.match(reply, /2 of 4 messages .*left out/);
});

test("many short messages also count against the budget", async () => {
  const { say, given, ask } = bench();
  for (let index = 0; index < 200; index++) {
    say("ok", new Date(Date.UTC(2026, 11, 1, 5, index)).toISOString());
  }
  const reply = await ask("summarize today", "2026-12-01T10:00:00.000Z");
  const kept = given[0]?.length ?? 0;
  assert.ok(kept > 50 && kept < 200);
  assert.match(reply, new RegExp(`${String(200 - kept)} of 200 messages`));
  // The list stays short, and the rest is counted.
  assert.equal(reply.match(/\/show /g)?.length, 10);
  assert.match(reply, new RegExp(`and ${String(kept - 10)} more`));
  assert.ok(reply.length <= 4_096);
});

test("a period with only one overlong message is not summarized in silence", async () => {
  const { say, given, ask } = bench();
  say("a".repeat(maxReadCharacters + 1), "2026-12-01T09:00:00Z");
  const reply = await ask("summarize today", "2026-12-01T10:00:00.000Z");
  assert.match(reply, /too long/);
  assert.equal(given.length, 0);
});

test("a single record that is too long is not summarized in silence", async () => {
  const { say, given, ask } = bench();
  const long = say("a".repeat(maxReadCharacters + 1), "2026-12-01T09:00:00Z");
  const short = say("we fly at nine", "2026-12-01T09:10:00Z");
  assert.match(await ask(`/summarize ${long}`, "2026-12-01T10:00:00.000Z"), /too long/);
  assert.equal(given.length, 0);
  assert.match(await ask(`/summarize ${short}`, "2026-12-01T10:00:00.000Z"), /^a summary/);
});

test("a summary of recent records says how many did not fit", async () => {
  const { say, given, ask } = bench();
  const long = "a".repeat(Math.floor(maxReadCharacters / 3));
  for (let hour = 1; hour <= 4; hour++) {
    say(`${String(hour)} ${long}`, `2026-12-01T0${String(hour)}:00:00Z`);
  }
  const reply = await ask("summarize my recent notes", "2026-12-01T10:00:00.000Z");
  assert.deepEqual(given[0]?.map((record) => record.text[0]), ["3", "4"]);
  assert.match(reply, /2 of 4 messages .*left out/);
});

test("a summary request may name a period, and nothing else changes", () => {
  const read = (text: string): Intent => parseIntent(inboundFor("text", { text }));
  const today = { kind: "summarize", recent: { period: "today" } };
  assert.deepEqual(read("summarize today"), today);
  assert.deepEqual(read("/summarize today"), today);
  assert.deepEqual(read("підсумуй сьогодні"), today);
  assert.deepEqual(read("Зроби підсумок за сьогодні."), today);
  assert.deepEqual(read("summarize my voice notes from yesterday"), {
    kind: "summarize",
    recent: { sourceTypes: ["audio"], period: "yesterday" },
  });
  assert.deepEqual(read("summarize this"), { kind: "summarize" });
  assert.deepEqual(read("/summarize 12-ab"), {
    kind: "summarize",
    recordId: "12-ab",
  });
  // A statement that opens with the same word is still a statement.
  assert.deepEqual(read("підсумок за сьогодні: все купили"), { kind: "capture" });
});

test("a record too long for an answer is named instead of being cut", async () => {
  const { chat, say, given, model } = bench();
  const id = say(`The hotel ${"x".repeat(maxReadCharacters)} costs 120`, "2026-11-04T10:00:00Z");
  const result = await answerQuestion(chat, "what does the hotel cost?", model(() => "120", () => true));
  assert.deepEqual(given, []);
  const reply = formatAnswerReply(result);
  assert.match(reply, /^What I found on that is too long for one answer\./);
  assert.ok(reply.includes(`/show ${id}`), reply);
});

test("an answer says how many of the records found did not fit", async () => {
  const { chat, say, given, model } = bench();
  for (const day of ["02", "03", "04"]) {
    say(`hotel ${"x".repeat(4_500)}`, `2026-11-${day}T10:00:00Z`);
  }
  const result = await answerQuestion(chat, "hotel", model(() => "120", () => true));
  const read = (given[0] ?? []).map(({ text }) => text);
  assert.equal(read.length, 2);
  assert.ok(read.join("").length <= maxReadCharacters);
  assert.match(formatAnswerReply(result), /^\(1 of 3 messages did not fit and are left out\.\)\n\n120/);
});
