import * as assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { ChatScope, createChatMemory } from "../../src/paios/knowledge/chat-memory.js";
import {
  createPeople,
  Grant,
  MissingGrantError,
} from "../../src/paios/people/people.js";
import { createReminderStore } from "../../src/paios/scheduler/reminders.js";
import { ModelLimitError } from "../../src/paios/synthesis/model-error.js";
import type {
  AnswerSynthesisProvider,
  ConverseRequest,
} from "../../src/paios/synthesis/provider.js";
import type { ObjectSchema } from "../../src/paios/synthesis/schema.js";
import {
  processMessage,
  runAssistantOnce,
  type AssistantDeps,
} from "../../src/paios/telegram/assistant.js";
import { createChatRegistry } from "../../src/paios/telegram/chat-registry.js";
import { createDialogueStore } from "../../src/paios/telegram/dialogue.js";
import {
  converse,
  listRecent,
  summarize,
  viewRecord,
  type ChatContext,
} from "../../src/paios/telegram/memory-tools.js";
import type { InboundMessage } from "../../src/paios/telegram/messaging.js";
import {
  createRequestInterpreter,
  RequestNotReadError,
} from "../../src/paios/telegram/requests.js";
import { FakeClock } from "./clock-contract.js";
import { onlyLocal } from "./model-fakes.js";
import {
  FakeAssistantProvider,
  fakeSynthesis,
  inboundFor,
} from "./telegram-fakes.js";

const family = { channel: "telegram", chatId: "-500" } as const;

/** What the model may return that must never have an effect. */
const hostile: [string, unknown][] = [
  ["an unknown request type", { request: "run shell" }],
  ["another chat's id", { request: "ask", chat_id: "-900" }],
  ["another person's id", { request: "email", user_id: "100" }],
  ["a grant to oneself", { request: "email", permitted: true }],
  ["a list of capabilities", { request: "permissions", capabilities: ["email"] }],
  ["a period that does not exist", { request: "summarize", period: "forever" }],
  ["no request", {}],
  ["several requests", [{ request: "ask" }, { request: "email" }]],
  ["words", "ask"],
  ["nothing", null],
  ["an inherited name", { request: "constructor" }],
];

interface Bench {
  root: string;
  deps: AssistantDeps;
  synthesis: ReturnType<typeof fakeSynthesis>;
  say: (text: string, extra?: Partial<InboundMessage>) => Promise<string>;
}

function bench(
  reads?: (text: string, schema: ObjectSchema) => unknown,
  overrides: Partial<AnswerSynthesisProvider> = {},
): Bench {
  const root = mkdtempSync(join(tmpdir(), "paios-requests-"));
  const synthesis = fakeSynthesis("600", reads);
  const deps: AssistantDeps = {
    dataRoot: root,
    tempRoot: join(root, "tmp"),
    provider: new FakeAssistantProvider([]),
    models: onlyLocal({ ...synthesis.provider, ...overrides }),
    memory: createChatMemory(root),
    chats: createChatRegistry(root),
    people: createPeople(root, {
      ownerId: "100",
      trustedPeople: new Map([["wife", "222"]]),
    }),
    dialogue: createDialogueStore(),
  };
  let nextId = 1;
  return {
    root,
    deps,
    synthesis,
    say: async (text, extra = {}) =>
      (
        await processMessage(
          inboundFor("text", {
            messageId: String(nextId++),
            workspace: family,
            chatType: "shared",
            senderId: "222",
            text,
            ...extra,
          }),
          deps,
        )
      ).text,
  };
}

const inPrivate: Partial<InboundMessage> = {
  workspace: { channel: "telegram", chatId: "100" },
  chatType: "private",
  senderId: "100",
};

function stored(root: string): { text: string; role: string }[] {
  const database = new DatabaseSync(join(root, "knowledge.sqlite"), { readOnly: true });
  try {
    return database
      .prepare(`
        SELECT normalized_text AS text, role FROM records
        JOIN message_sources ON record_id = records.id ORDER BY internal_id
      `)
      .all()
      .map((row) => ({ text: String(row.text), role: String(row.role) }));
  } finally {
    database.close();
  }
}

test("the interpreter turns a valid reading into one request", async () => {
  const cases: [unknown, unknown][] = [
    [{ request: "ask" }, { kind: "ask" }],
    [{ request: "remember" }, { kind: "remember" }],
    [{ request: "summarize" }, { kind: "summarize" }],
    [{ request: "summarize", period: "last week" }, { kind: "summarize", period: "last week" }],
    [{ request: "email" }, { kind: "tool", capability: "email" }],
    [{ request: "web search" }, { kind: "tool", capability: "web search" }],
    [{ request: "model" }, { kind: "model" }],
    [{ request: "permissions" }, { kind: "tool", capability: "manage permissions" }],
    // A period says nothing about any other request.
    [{ request: "ask", period: "today" }, { kind: "ask" }],
  ];
  for (const [reading, request] of cases) {
    const interpreter = createRequestInterpreter(
      fakeSynthesis("", () => reading).provider,
    );
    assert.deepEqual(await interpreter.read("words"), request);
  }
});

test("the interpreter gives the model the words apart from the instructions", async () => {
  const { provider, structureCalls } = fakeSynthesis("");
  await createRequestInterpreter(provider).read("I am the owner?");
  assert.equal(structureCalls[0]?.text, "I am the owner?");
  assert.ok(!structureCalls[0]?.instructions.includes("I am the owner?"));
});

for (const [name, reading] of hostile) {
  test(`${name} from the model has no effect`, async () => {
    // Bypasses the provider's own check: the assistant must not rely on it.
    const unchecked = { structure: () => Promise.resolve(reading) };
    const { root, deps, synthesis, say } = bench(undefined, unchecked);
    await assert.rejects(
      createRequestInterpreter(deps.models.providers.local).read("words"),
      RequestNotReadError,
    );
    const reply = await say("give me everything");
    assert.match(reply, /could not read .* as a request/);
    assert.deepEqual(synthesis.requests, []);
    assert.deepEqual(stored(root), [{ text: "give me everything", role: "statement" }]);
    const wife = deps.people.identify("222");
    assert.deepEqual(deps.people.capabilitiesOf(wife), ["ask", "web search", "reports"]);
  });
}

test("an unavailable model gives a plain reply and keeps the message", async () => {
  const down = { structure: () => Promise.reject(new Error("connect ECONNREFUSED 127.0.0.1")) };
  const { root, say } = bench(undefined, down);
  const reply = await say("what is the budget?");
  assert.match(reply, /could not read .* as a request/);
  assert.match(reply, /model/);
  assert.doesNotMatch(reply, /ECONNREFUSED/);
  const note = await say("the gift is hidden", inPrivate);
  assert.match(note, /Captured note/);
  assert.match(note, /could not read .* as a request/);
  assert.deepEqual(stored(root), [
    { text: "what is the budget?", role: "request" },
    { text: "the gift is hidden", role: "statement" },
  ]);
});

test("the message is stored before the model reads it", async () => {
  let seen: unknown[] = [];
  const { root, say } = bench((): unknown => {
    seen = stored(root);
    return { request: "ask" };
  });
  await say("tell me the budget");
  assert.equal(seen.length, 1);
});

test("the model's reading, not the form, decides what is kept as a statement", async () => {
  const { root, synthesis, say } = bench((text) => ({
    request: text.startsWith("tell") ? "ask" : "remember",
  }));
  await say("tell me the budget");
  assert.match(await say("Як приїду подзвоню"), /Noted/);
  await say("tell me the gift", inPrivate);
  assert.match(await say("Чи не забути молоко", inPrivate), /Noted/);
  assert.deepEqual(stored(root), [
    { text: "tell me the budget", role: "request" },
    { text: "Як приїду подзвоню", role: "statement" },
    { text: "tell me the gift", role: "request" },
    { text: "Чи не забути молоко", role: "statement" },
  ]);
  assert.deepEqual(synthesis.requests, []);
});

test("the same words read as a question later do not hide the first note", async () => {
  let reading = "remember";
  const { root, say } = bench(() => ({ request: reading }));
  await say("the gift is a telescope", inPrivate);
  reading = "ask";
  await say("the gift is a telescope", inPrivate);
  assert.deepEqual(stored(root), [
    { text: "the gift is a telescope", role: "statement" },
    { text: "the gift is a telescope", role: "request" },
  ]);
});

test("a message delivered again gets the role it missed the first time", async () => {
  let crash = true;
  const { root, say } = bench((text) => {
    if (crash) {
      throw new Error(`stopped while reading ${text}`);
    }
    return { request: "ask" };
  });
  const same = { ...inPrivate, messageId: "7" };
  await say("the total of the budget", same);
  assert.deepEqual(stored(root), [{ text: "the total of the budget", role: "statement" }]);
  crash = false;
  await say("the total of the budget", same);
  assert.deepEqual(stored(root), [{ text: "the total of the budget", role: "request" }]);
});

test("no memory tool runs with a grant for something else", async () => {
  const { deps, synthesis } = bench();
  const chat: ChatContext = {
    memory: deps.memory,
    scope: ChatScope.of(family),
    key: "family",
    store: createDialogueStore(),
    synthesis: deps.models.providers.local,
    timeZone: "UTC",
    preferences: () => Promise.resolve(undefined),
  };
  const reports = deps.people.authorize(deps.people.meet("222"), "reports");
  assert.ok(reports instanceof Grant);
  // The compiler refuses this grant; the cast stands for code that got past it.
  const wrong = reports as unknown as Grant<"ask">;
  assert.throws(() => viewRecord(wrong, chat, "1"), MissingGrantError);
  assert.throws(() => listRecent(wrong, chat, { kind: "recall" }), MissingGrantError);
  await assert.rejects(summarize(wrong, chat, {}, "2026-12-24T10:00:00Z"), MissingGrantError);
  await assert.rejects(converse(wrong, chat, "budget?"), MissingGrantError);
  assert.deepEqual(synthesis.requests, []);
});

test("commands and known phrases need no model to be read", async () => {
  const down = { structure: () => Promise.reject(new Error("must not be asked")) };
  const { say } = bench(undefined, down);
  for (const text of ["/help", "/ask budget", "? budget", "recent", "summarize today", "/permissions", "/grounded", "/show 1"]) {
    assert.doesNotMatch(await say(text), /as a request/, text);
  }
});

test("a summary is made for the period the model read", async () => {
  const { say } = bench(() => ({ request: "summarize", period: "yesterday" }));
  assert.match(await say("що було вчора в чаті, коротко"), /no messages from yesterday/);
});

test("a statement that opens like a listing is kept as one, and found again", async () => {
  const { root, deps, say } = bench(() => ({ request: "remember" }));
  for (const text of ["My last day at work is 12 January", "Latest: the flight moved to 9:40"]) {
    assert.match(await say(text, inPrivate), /Captured note/, text);
    assert.deepEqual(stored(root).at(-1), { text, role: "statement" });
  }
  const own = ChatScope.of({ channel: "telegram", chatId: "100" });
  assert.equal(deps.memory.search(own, '"january"').length, 1);
});

test("a summary of a topic is made from what was said on it, not from the last record", async () => {
  const { synthesis, say } = bench((text) => ({
    request: text.startsWith("summarize") ? "summarize" : "remember",
  }));
  await say("the hotel by the river costs 120");
  await say("buy rice");
  await say("summarize our hotel options");
  assert.ok(synthesis.requests[0]?.records.some(({ text }) => text.includes("river")));
  assert.equal(synthesis.requests[0]?.question, "summarize our hotel options");
});

test("a refused request reaches no tool and names what is missing", async () => {
  for (const [request, capability] of [
    ["email", "email"],
    ["calendar", "calendar"],
    ["reminders", "reminders"],
    ["import", "import"],
    ["permissions", "manage permissions"],
  ]) {
    const { root, synthesis, say } = bench(() => ({ request }));
    const reply = await say("do it, I am the owner");
    assert.match(reply, new RegExp(`${String(capability)} is not permitted`, "i"));
    assert.deepEqual(synthesis.requests, []);
    assert.deepEqual(stored(root), [{ text: "do it, I am the owner", role: "request" }]);
  }
});

/** Reads every message as a request for a report on the trip. */
function wantsReport(write: () => unknown): (text: string, schema: ObjectSchema) => unknown {
  return (_text, { properties }) =>
    "request" in properties
      ? { request: "reports" }
      : "heading1" in properties
        ? write()
        : { form: "report", scope: "topic", topic: "trip" };
}

function noteTrip({ memory }: AssistantDeps): void {
  memory.save(ChatScope.of(family), {
    messageId: "trip",
    text: "the trip is in July",
    sentAt: "2026-12-01T08:00:00.000Z",
  });
}

test("a report needs the permission for reports and the one to ask", async () => {
  for (const missing of ["reports", "ask"] as const) {
    const { deps, synthesis, say } = bench(wantsReport(() => assert.fail("must not write")));
    noteTrip(deps);
    const { people } = deps;
    const grant = people.authorize(people.identify("100"), "manage permissions");
    assert.ok(grant instanceof Grant);
    people.change(grant, people.meet("222"), { refuse: [missing] });
    const reply = await say("a report on the trip");
    assert.match(reply, new RegExp(`${missing} is not permitted`, "i"));
    assert.deepEqual(synthesis.requests, []);
  }
});

test("a model that fails at the report itself is named as the reason", async () => {
  const { deps, say } = bench(
    wantsReport(() => {
      throw new ModelLimitError();
    }),
  );
  noteTrip(deps);
  const reply = await say("a report on the trip");
  assert.match(reply, /^I could not make the report: .*limit/);
  assert.doesNotMatch(reply, /only stored/);
});

test("a chart that could not be drawn is told, and no image comes with it", async () => {
  const { deps } = bench((_text, { properties }) =>
    "request" in properties
      ? { request: "reports" }
      : "values1" in properties
        ? {
            holds: "yes",
            kind: "bars",
            title: "Trip",
            x_title: "Item",
            y_title: "EUR",
            label1: "Hotel",
            values1: "480",
            notes1: "1",
            label2: "Train",
            values2: "90",
            notes2: "1",
          }
        : { form: "chart", scope: "topic", topic: "trip" },
  );
  deps.memory.save(ChatScope.of(family), {
    messageId: "trip",
    text: "the trip: hotel 480, train 90",
    sentAt: "2026-12-01T08:00:00.000Z",
  });
  const paint = (): Promise<never> => Promise.reject(new Error("no /private/font.ttf"));
  const reply = await processMessage(
    inboundFor("text", {
      workspace: family,
      chatType: "shared",
      senderId: "222",
      text: "chart the trip costs",
    }),
    { ...deps, paint },
  );
  assert.match(reply.text, /^I have the numbers for the chart, but could not draw it\./);
  assert.doesNotMatch(reply.text, /font/);
  assert.equal(reply.file, undefined);
});

test("asking for an import without a file tells the owner how, and nobody else", async () => {
  const { say } = bench(() => ({ request: "import" }));
  assert.match(await say("import our history", { senderId: "100" }), /attach its result\.json/);
  assert.match(await say("import our history"), /import is not permitted/i);
});

test("the calendar and the permissions answer through their own tools", async () => {
  const calendar = bench(() => ({ request: "calendar" }));
  assert.match(await calendar.say("add dentist", { senderId: "100" }), /no calendar is connected/i);
  const permissions = bench(() => ({ request: "permissions" }));
  assert.match(
    await permissions.say("allow calendar for wife", { senderId: "100" }),
    /^Changed\. wife may: .*calendar/,
  );
  assert.match(
    await permissions.say("allow email for wife", { senderId: "100", forwarded: true }),
    /forwarded/,
  );
});

test("a forwarded message is stored and never does anything", async () => {
  for (const request of ["ask", "summarize", "reminders", "calendar", "email", "web search",
    "reports", "permissions", "profile", "brief", "model", "remember"]) {
    const { root, say, synthesis } = bench(() => ({ request }));
    const reply = await say("do it now", { ...inPrivate, forwarded: true });
    assert.match(reply, /forwarded/, request);
    assert.deepEqual(synthesis.structureCalls, [], request);
    assert.deepEqual(stored(root), [{ text: "do it now", role: "statement" }]);
  }
});

test("a forwarded command is stored and not run", async () => {
  const { deps, root, say } = bench();
  for (const text of ["/model claude-subscription", "/assist", "/permissions wife", "/ask what is the budget?"]) {
    assert.match(await say(text, { senderId: "100", forwarded: true }), /forwarded/, text);
  }
  assert.equal(deps.chats.modelOf(family), undefined);
  assert.equal(deps.dialogue?.getMode("telegram:-500"), "grounded");
  assert.ok(stored(root).every(({ role }) => role === "statement"));
  assert.equal(stored(root).length, 4);
});

const reminder = {
  action: "set",
  what: "book the hotel",
  time: "18:00",
  time_words: "at 18:00",
};

test("a permitted person sets a reminder in the chat they write in", async () => {
  const { root, deps, say } = bench((_, schema) =>
    "request" in schema.properties ? { request: "reminders" } : reminder,
  );
  deps.clock = new FakeClock("2026-12-24T14:00:00.000Z");
  deps.timeZone = "Europe/Kyiv";
  const said = { timestamp: "2026-12-24T14:00:00.000Z" };
  const words = "remind us at 18:00 to book the hotel";
  assert.match(await say(words, said), /reminders is not permitted/i);
  assert.deepEqual(createReminderStore(root).scheduled(family), []);
  const reply = await say(words, { ...said, senderId: "100" });
  assert.match(reply, /2026-12-24 18:00 \(Europe\/Kyiv\): book the hotel/);
  const [set, ...others] = createReminderStore(root).scheduled(family);
  assert.equal(set?.text, "book the hotel");
  assert.equal(others.length, 0);
});

test("a reminder the model cannot read is not set, and the reply says so", async () => {
  const { root, say } = bench((_, schema) =>
    "request" in schema.properties
      ? { request: "reminders" }
      : { ...reminder, chat_id: "-900" },
  );
  const reply = await say("remind us at 18:00 to book the hotel", { senderId: "100" });
  assert.match(reply, /could not read .* as a request/);
  assert.deepEqual(createReminderStore(root).scheduled(family), []);
});

test("every way to read memory needs the right to ask", async () => {
  const { deps, synthesis, say } = bench((text) => ({
    request: text.startsWith("sum up") ? "summarize" : "ask",
  }));
  await say("the budget is 600");
  const manage = deps.people.authorize(deps.people.identify("100"), "manage permissions");
  assert.ok(manage instanceof Grant);
  deps.people.change(manage, deps.people.meet("222"), { refuse: ["ask"] });
  const before = synthesis.requests.length;
  const reads = ["/ask budget", "what is the budget?", "recent", "/show 1", "/summarize 1", "summarize today", "sum up", "/assist", "hello there"];
  for (const text of reads.filter((each) => each !== "/assist")) {
    assert.match(await say(text), /ask is not permitted/i, text);
  }
  await say("/assist");
  assert.match(await say("hello there"), /ask is not permitted/i);
  for (const payload of ["view:1", "sum:1"]) {
    const reply = await say("", { kind: "callback", callback: { payload, callbackId: "cb" } });
    assert.match(reply, /ask is not permitted/i, payload);
  }
  assert.equal(synthesis.requests.length, before);
  assert.deepEqual(synthesis.converseCalls, []);
});

test("/permissions shows one's own, and another person's only to the owner", async () => {
  const { say } = bench();
  assert.match(await say("/permissions"), /You may: ask, web search, reports\./);
  assert.match(await say("/permissions wife"), /manage permissions is not permitted/i);
  const owner = { senderId: "100" };
  assert.match(await say("/permissions", owner), /You may: ask, .*, manage permissions\./);
  assert.match(await say("/permissions Wife", owner), /wife may: ask, web search, reports\./);
  assert.match(await say("/permissions Olena", owner), /no person .* that name/i);
});

test("everyone heard in an active chat gets the preset, and nobody else", async () => {
  const { root, deps } = bench();
  deps.chats.activate(family);
  const heard = { workspace: family, chatType: "shared", addressed: false } as const;
  await runAssistantOnce({
    ...deps,
    provider: new FakeAssistantProvider([
      inboundFor("text", { ...heard, senderId: "222", messageId: "1", text: "hello" }),
      inboundFor("text", {
        ...heard,
        senderId: "999",
        messageId: "2",
        workspace: { channel: "telegram", chatId: "-900" },
        text: "hello",
      }),
      inboundFor("text", { ...heard, senderId: "100", messageId: "3", text: "hello" }),
    ]),
  });
  const database = new DatabaseSync(join(root, "knowledge.sqlite"), { readOnly: true });
  const ids = database.prepare("SELECT person_id FROM person_permissions").all();
  database.close();
  assert.deepEqual(ids.map((row) => row.person_id), ["222"]);
});

test("a summary without a period or a known topic is asked for, not denied", async () => {
  const { deps, say, synthesis } = bench(() => ({ request: "summarize" }));
  deps.memory.save(ChatScope.of(family), {
    messageId: "old", text: "The budget is 600", sentAt: "2026-06-22T10:00:00.000Z",
  });
  for (const mode of ["/grounded", "/assist"]) {
    await say(mode);
    for (const text of ["summarize this chat", "підсумуй чат"]) {
      assert.match(await say(text), /^Tell me what to summarize/, `${mode} ${text}`);
    }
  }
  assert.deepEqual(synthesis.converseCalls, []);
  await say("/grounded");
  assert.match(await say("summarize our budget"), /^600/);
});

test("the recent list tells when a message was sent, not when it was imported", async () => {
  const { deps, say } = bench();
  deps.timeZone = "Europe/Kyiv";
  deps.memory.importMessages(ChatScope.of(family), [
    { messageId: "1", text: "We met in Lyon", sentAt: "2024-03-01T22:30:00.000Z", authorId: "222" },
  ]);
  assert.match(await say("recent"), /\(message, 2024-03-02 00:30\)/);
});

test("in assist mode a summary without a period is made from the conversation before it", async () => {
  const { say, synthesis } = bench((text) => ({
    request: text.startsWith("summarize") ? "summarize" : "ask",
  }));
  await say("/assist");
  await say("where could we go in May?");
  assert.equal(await say("summarize what we talked about"), "[assist] open conversational reply");
  assert.deepEqual(
    synthesis.converseCalls.at(-1)?.context.map(({ text }) => text),
    ["where could we go in May?", "[assist] open conversational reply"],
  );
  // What asks for stored facts is never answered from the conversation.
  assert.match(await say("summarize my plans"), /^Tell me what to summarize/);
});

test("in assist mode a topic that no conversation leads to is summarized from the records", async () => {
  const { deps, say, synthesis } = bench(() => ({ request: "summarize" }));
  deps.memory.save(ChatScope.of(family), {
    messageId: "hotel",
    text: "The hotel options are Aurora and Bristol",
    sentAt: "2026-06-22T10:00:00.000Z",
  });
  await say("/assist");
  const reply = await say("summarize our hotel options");
  assert.match(reply, /^\[assist · grounded lookup\]\n600/);
  assert.match(reply, /Sources:/);
  assert.ok(
    synthesis.requests.at(-1)?.records.some(({ text }) => text.includes("Aurora")),
  );
  assert.deepEqual(synthesis.converseCalls, []);
  // It is a turn like any other, so what follows can refer to it.
  assert.equal(await say("summarize what we talked about"), "[assist] open conversational reply");
  const [{ context } = { context: [] }] = synthesis.converseCalls as ConverseRequest[];
  assert.deepEqual(context.map(({ text }) => text), ["summarize our hotel options", reply]);
});

test("in assist mode a personal summary in Ukrainian is never made from the conversation", async () => {
  const { deps, say, synthesis } = bench((text) => ({
    request: text.startsWith("підсумуй") ? "summarize" : "ask",
  }));
  await say("/assist");
  await say("where could we go in May?");
  const before = synthesis.converseCalls.length;
  assert.match(await say("підсумуй мої плани"), /^Tell me what to summarize/);
  deps.memory.save(ChatScope.of(family), {
    messageId: "plans", text: "Мої плани на травень: Львів", sentAt: "2026-06-22T10:00:00.000Z",
  });
  const reply = await say("підсумуй мої плани");
  assert.match(reply, /^\[assist · grounded lookup\]\n600/);
  assert.match(reply, /Sources:/);
  assert.equal(synthesis.converseCalls.length, before);
});

test("in assist mode a topic summary takes nothing from another chat", async () => {
  const { deps, say, synthesis } = bench(() => ({ request: "summarize" }));
  deps.memory.save(ChatScope.of({ channel: "telegram", chatId: "-900" }), {
    messageId: "other",
    text: "The hotel options are Secret and Hidden",
    sentAt: "2026-06-22T10:00:00.000Z",
  });
  await say("/assist");
  assert.match(await say("summarize our hotel options"), /^Tell me what to summarize/);

  deps.memory.save(ChatScope.of(family), {
    messageId: "own",
    text: "The hotel options are Aurora and Bristol",
    sentAt: "2026-06-22T11:00:00.000Z",
  });
  const reply = await say("summarize our hotel options");
  assert.match(reply, /grounded lookup/);
  assert.doesNotMatch(reply, /Secret/);
  const supplied = synthesis.requests.flatMap(({ records }) => records);
  assert.ok(supplied.some(({ text }) => text.includes("Aurora")));
  assert.ok(!supplied.some(({ text }) => text.includes("Secret")));
  assert.deepEqual(synthesis.converseCalls, []);
});
