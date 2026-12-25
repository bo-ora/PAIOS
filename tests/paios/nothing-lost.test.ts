import * as assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import {
  ChatScope,
  createChatMemory,
  type ChatMemory,
} from "../../src/paios/knowledge/chat-memory.js";
import type { LogEvent } from "../../src/paios/logging.js";
import { createPeople } from "../../src/paios/people/people.js";
import { createReminderStore } from "../../src/paios/scheduler/reminders.js";
import {
  runAssistant,
  runAssistantOnce,
  type AssistantDeps,
} from "../../src/paios/telegram/assistant.js";
import { createChatRegistry } from "../../src/paios/telegram/chat-registry.js";
import { createFileCursorStore } from "../../src/paios/telegram/cursor-store.js";
import { createRequestQueue } from "../../src/paios/telegram/request-queue.js";
import { createSpool } from "../../src/paios/telegram/spool.js";
import { createTelegramProvider } from "../../src/paios/telegram/telegram-provider.js";
import { FakeClock } from "./clock-contract.js";
import { FakeTelegram, fakeToken, type FakeChat } from "./fake-telegram.js";
import { onlyLocal } from "./model-fakes.js";
import {
  fakeAudioOptions,
  fakeSynthesis,
  inboundFor,
  inlineTranscription,
  wavBytes,
} from "./telegram-fakes.js";

const roots: string[] = [];

after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "paios-nothing-lost-"));
  roots.push(root);
  return root;
}

const owner = { id: 100, first_name: "Owner" };
const wife = { id: 222, first_name: "Wife" };
const family: FakeChat = { id: -500, type: "group" };
const ownerChat: FakeChat = { id: 100, type: "private" };

interface Bench {
  root: string;
  telegram: FakeTelegram;
  memory: ChatMemory;
  log: LogEvent[];
  synthesis: ReturnType<typeof fakeSynthesis>;
  /** The deps of an assistant started on the data folder just now. */
  start: (extra?: Partial<AssistantDeps>) => AssistantDeps;
  texts: (chatId: string) => string[];
  waiting: () => string[];
}

function bench(answer = "600"): Bench {
  const root = temporaryRoot();
  const telegram = new FakeTelegram();
  const memory = createChatMemory(root);
  const log: LogEvent[] = [];
  const synthesis = fakeSynthesis(answer);
  createChatRegistry(root).activate({ channel: "telegram", chatId: "-500" });
  const scopeOf = (chatId: string): ChatScope =>
    ChatScope.of({ channel: "telegram", chatId });
  return {
    root,
    telegram,
    memory,
    log,
    synthesis,
    start: (extra = {}) => ({
      dataRoot: root,
      tempRoot: join(root, "tmp"),
      provider: createTelegramProvider({
        config: { botToken: fakeToken },
        cursorStore: createFileCursorStore(root),
        fetch: async (url, init) => {
          // As on a network, other work gets its turn meanwhile.
          await new Promise(setImmediate);
          return telegram.fetch(url, init);
        },
      }),
      models: onlyLocal(synthesis.provider),
      memory,
      people: createPeople(root, { ownerId: "100" }),
      chats: createChatRegistry(root),
      sleep: () => Promise.resolve(),
      log: (event) => log.push(event),
      ...extra,
    }),
    // Oldest first.
    texts: (chatId) =>
      memory
        .list(scopeOf(chatId))
        .map(({ id }) => memory.get(scopeOf(chatId), id)?.normalizedText ?? "")
        .reverse(),
    waiting: () => createRequestQueue(root).lanes(),
  };
}

function outcomes(log: LogEvent[]): string[] {
  return log.map(({ event, outcome }) => `${event} ${outcome}`);
}

async function until(holds: () => boolean, what: string): Promise<void> {
  for (let round = 0; !holds(); round += 1) {
    assert.ok(round < 500, `never happened: ${what}`);
    await delay(10);
  }
}

// ---- Crashes ----

const child = fileURLToPath(new URL("./crashing-assistant.js", import.meta.url));

/** Exit code of one round that ends right before the given step. */
function round(
  root: string,
  crashAt: number,
  mode: "talk" | "quiet" | "reminder" = "talk",
): Promise<number> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [child, root, String(crashAt), mode], (error, _, stderr) => {
      const code = error === null ? 0 : Number(error.code);
      if (code === 0 || code === 9) {
        resolve(code);
      } else {
        reject(new Error(stderr));
      }
    });
  });
}

/** The states of all records; a chat memory shows only those that are ready. */
function statesIn(root: string): string[] {
  const database = new DatabaseSync(join(root, "knowledge.sqlite"));
  try {
    return database
      .prepare("SELECT state FROM records")
      .all()
      .map(({ state }) => String(state));
  } finally {
    database.close();
  }
}

function storedIn(root: string): { texts: string[]; unfinished: unknown } {
  const database = new DatabaseSync(join(root, "knowledge.sqlite"));
  try {
    return {
      texts: database
        .prepare("SELECT normalized_text AS text FROM records ORDER BY text")
        .all()
        .map(({ text }) => String(text)),
      unfinished: database
        .prepare(
          "SELECT COUNT(*) AS n FROM assistant_requests WHERE finished_at IS NULL",
        )
        .get()?.n,
    };
  } finally {
    database.close();
  }
}

/** Calls `check` for every step of a round, until a round has fewer steps. */
async function atEveryStep(
  check: (crashAt: number) => Promise<"crashed" | "completed">,
): Promise<void> {
  const batch = 8;
  for (let first = 1; ; first += batch) {
    assert.ok(first < 1_000, "the round never completes");
    const results = await Promise.all(
      Array.from({ length: batch }, (_, index) => check(first + index)),
    );
    if (results.includes("completed")) {
      return;
    }
  }
}

/**
 * A crash between sending a reply and writing that down repeats it once. The
 * chats are answered side by side, so it can happen in each.
 */
function assertAnswered(root: string, chatIds: string[]): void {
  const sent = readFileSync(join(root, "sent.log"), "utf8").trim().split("\n");
  for (const chatId of chatIds) {
    const replies = sent.filter((to) => to === chatId).length;
    assert.ok(replies === 1 || replies === 2, `${replies} to ${chatId}`);
  }
}

test("a crash before any step loses no message and stores none twice", async () => {
  await atEveryStep(async (crashAt) => {
    const root = temporaryRoot();
    if ((await round(root, crashAt)) === 0) {
      return "completed";
    }
    assert.equal(await round(root, 0), 0);
    const { texts, unfinished } = storedIn(root);
    assert.deepEqual(
      texts,
      [
        "@paios_test_bot when do the bins go out?",
        "The gift budget is 90",
        "buy rice and lentils",
        "the bins go out on Friday",
      ],
      `after a crash at step ${crashAt}`,
    );
    assert.equal(unfinished, 0);
    assertAnswered(root, ["-500", "100"]);
    return "crashed";
  });
});

test("a crash while the spool is emptied loses no message and stores none twice", async () => {
  const { root: spooled, telegram, start } = bench();
  const holder = new DatabaseSync(join(spooled, "knowledge.sqlite"));
  holder.exec("BEGIN EXCLUSIVE");
  telegram.message(family, wife, { text: "the bins go out on Friday" });
  telegram.mention(family, wife, "when do the bins go out?");
  try {
    await runAssistantOnce(start());
  } finally {
    holder.close();
  }
  assert.equal(createSpool(spooled).size(), 2);

  await atEveryStep(async (crashAt) => {
    const root = temporaryRoot();
    cpSync(spooled, root, { recursive: true });
    if ((await round(root, crashAt, "quiet")) === 0) {
      return "completed";
    }
    assert.equal(await round(root, 0, "quiet"), 0);
    const { texts, unfinished } = storedIn(root);
    assert.deepEqual(
      texts,
      [
        "@paios_test_bot when do the bins go out?",
        "the bins go out on Friday",
      ],
      `after a crash at step ${crashAt}`,
    );
    assert.equal(unfinished, 0);
    assert.equal(createSpool(root).size(), 0);
    assertAnswered(root, ["-500"]);
    return "crashed";
  });
});

test("a crash while a reminder is set or delivered sets one and delivers it", async () => {
  await atEveryStep(async (crashAt) => {
    const root = temporaryRoot();
    if ((await round(root, crashAt, "reminder")) === 0) {
      return "completed";
    }
    assert.equal(await round(root, 0, "reminder"), 0);
    const database = new DatabaseSync(join(root, "knowledge.sqlite"));
    try {
      assert.deepEqual(
        database.prepare("SELECT text, state FROM reminders").all().map((row) => ({ ...row })),
        [{ text: "book the hotel", state: "delivered" }],
        `after a crash at step ${crashAt}`,
      );
    } finally {
      database.close();
    }
    // The confirmation and the reminder; one of them may have come twice.
    const sent = readFileSync(join(root, "sent.log"), "utf8").trim().split("\n");
    assert.ok(sent.length === 2 || sent.length === 3, `${sent.length} messages`);
    return "crashed";
  });
});

// ---- A store that is away ----

test("messages wait in the spool while the store is locked, then are stored in order", async () => {
  const { root, telegram, start, texts, log } = bench();
  const holder = new DatabaseSync(join(root, "knowledge.sqlite"));
  holder.exec("BEGIN EXCLUSIVE");
  telegram.message(family, wife, { text: "first" });
  telegram.mention(family, wife, "second?");
  telegram.message(family, wife, { text: "third" });
  try {
    await runAssistantOnce(start());
  } finally {
    holder.close();
  }
  assert.deepEqual(outcomes(log), [
    "requests waiting",
    ...Array<string>(3).fill("message queued"),
    "reminders waiting",
    "tours waiting",
    "profile waiting",
    "brief waiting",
  ]);
  assert.ok(log.every(({ reason }) => reason === "database is locked"));
  assert.equal(createSpool(root).size(), 3);
  assert.deepEqual(telegram.sent, []);
  log.length = 0;

  // Started again, and with a message that must not overtake the others.
  telegram.message(family, wife, { text: "fourth" });
  await runAssistantOnce(start());
  assert.deepEqual(texts("-500"), [
    "first",
    "@paios_test_bot second?",
    "third",
    "fourth",
  ]);
  assert.equal(telegram.sent.length, 1);
  assert.equal(telegram.pendingCount, 1);
  assert.equal(createSpool(root).size(), 0);
  assert.deepEqual(outcomes(log).sort(), Array(4).fill("message handled"));
});

test("a message stored before it left the spool is stored and answered once", async () => {
  const { root, telegram, start, texts } = bench();
  const ping = inboundFor("text", {
    text: "what is the budget?",
    cursor: "7",
    messageId: "7",
  });
  createSpool(root).put(ping);
  await runAssistantOnce(start());
  createSpool(root).put(ping);
  await runAssistantOnce(start());
  assert.deepEqual(texts("100"), ["what is the budget?"]);
  assert.equal(telegram.sent.length, 1);
  assert.equal(createSpool(root).size(), 0);
});

test("a message that breaks the code is set aside and blocks no other", async () => {
  const { root, telegram, start, memory, texts, log } = bench();
  const broken: ChatMemory = {
    ...memory,
    save: (scope, input) => {
      if (input.text === "poison") {
        throw new TypeError("a mistake in the program");
      }
      return memory.save(scope, input);
    },
  };
  telegram.message(family, wife, { text: "poison" });
  telegram.message(family, wife, { text: "food" });
  await runAssistantOnce(start({ memory: broken }));
  assert.deepEqual(texts("-500"), ["food"]);
  assert.deepEqual(outcomes(log), ["message error", "message handled"]);
  assert.equal(createSpool(root).asideCount(), 1);
  assert.equal(createSpool(root).size(), 0);
});

// ---- Requests ----

test("a slow answer holds up neither the capture nor another chat", async () => {
  const { telegram, start, synthesis, texts } = bench();
  let release = (): void => undefined;
  const slow = new Promise<void>((resolve) => (release = resolve));
  let stopped = false;
  const deps = start({
    models: onlyLocal({
      ...synthesis.provider,
      synthesize: async (request) => {
        if (request.question.includes("slow")) {
          await slow;
        }
        return synthesis.provider.synthesize(request);
      },
    }),
  });
  for (const chat of [family, ownerChat]) {
    telegram.message(chat, owner, { text: "slow and fast budget: 600" });
  }
  telegram.mention(family, owner, "slow budget?");
  telegram.mention(family, owner, "fast budget?");
  telegram.message(ownerChat, owner, { text: "fast budget?" });
  const running = runAssistant(deps, { stop: () => stopped });
  try {
    await until(() => telegram.sent.length === 2, "the other chat is answered");
    telegram.message(family, wife, { text: "said meanwhile" });
    await until(() => texts("-500").includes("said meanwhile"), "it is stored");
    // The second question of the family chat waits for the first.
    assert.ok(telegram.sent.every(({ chatId }) => chatId === "100"));
  } finally {
    stopped = true;
    release();
    await running;
  }
  assert.equal(telegram.sent.filter(({ chatId }) => chatId === "-500").length, 2);
  assert.deepEqual(
    synthesis.requests.map(({ question }) => question).slice(-2),
    ["slow budget?", "fast budget?"],
  );
});

test("a reply that cannot be sent now is sent later, without a second answer", async () => {
  const { telegram, start, synthesis, memory, waiting } = bench();
  memory.save(ChatScope.of({ channel: "telegram", chatId: "-500" }), {
    messageId: "1",
    text: "the budget is 600",
    sentAt: "2026-12-01T10:00:00Z",
  });
  telegram.mention(family, wife, "what is the budget?");
  telegram.failing.add("sendMessage");
  await runAssistantOnce(start());
  assert.deepEqual(waiting(), ["telegram:-500"]);
  telegram.failing.clear();
  await runAssistantOnce(start());
  assert.equal(telegram.sent.length, 1);
  assert.equal(synthesis.requests.length, 1);
  assert.deepEqual(waiting(), []);
});

test("a long answer is sent in parts and goes on where it stopped", async () => {
  const words = Array.from({ length: 1_500 }, (_, i) => `word${i}`).join(" ");
  const { telegram, start, memory } = bench(words);
  memory.save(ChatScope.of({ channel: "telegram", chatId: "-500" }), {
    messageId: "1",
    text: "the budget is 600",
    sentAt: "2026-12-01T10:00:00Z",
  });
  telegram.mention(family, wife, "what is the budget?");
  const { provider } = start();
  let sends = 0;
  await runAssistantOnce(
    start({
      provider: {
        ...provider,
        maxReplyLength: provider.maxReplyLength,
        sendReply: (reply) => {
          sends += 1;
          return sends === 1
            ? provider.sendReply(reply)
            : Promise.reject(new Error("connection lost"));
        },
      },
    }),
  );
  assert.equal(telegram.sent.length, 1);
  await runAssistantOnce(start());
  assert.ok(telegram.sent.length > 2);
  const all = telegram.sent.map(({ text }) => text).join(" ");
  assert.deepEqual(all.match(/word\d+/g), words.split(" "));
  assert.match(telegram.sent.at(-1)?.text ?? "", /\/show /);
});

test("a refused reply is logged and does not block the next one", async () => {
  const { telegram, start, log, waiting } = bench();
  telegram.mention(family, wife, "help");
  telegram.refusing.add("sendMessage");
  await runAssistantOnce(start());
  assert.deepEqual(outcomes(log), ["message undeliverable"]);
  assert.deepEqual(waiting(), []);
  telegram.refusing.clear();
  telegram.mention(family, wife, "help");
  await runAssistantOnce(start());
  assert.equal(telegram.sent.length, 1);
});

test("a tap is answered even when its button can no longer be released", async () => {
  const { telegram, start } = bench();
  telegram.refusing.add("answerCallbackQuery");
  telegram.deliver({
    callback_query: {
      id: "old",
      from: owner,
      message: { message_id: 5, chat: ownerChat, date: 1_750_000_000 },
      data: "view:missing",
    },
  });
  await runAssistantOnce(start());
  assert.match(telegram.sent[0]?.text ?? "", /not found/i);
});

test("an unanswered request follows its chat to the new id", async () => {
  const { telegram, start } = bench();
  telegram.mention(family, wife, "help");
  telegram.failing.add("sendMessage");
  await runAssistantOnce(start());
  telegram.failing.clear();
  telegram.message(family, wife, { migrate_to_chat_id: -1001 });
  // The first round sends to the old id, as the move is not known before.
  telegram.failing.add("sendMessage");
  await runAssistantOnce(start());
  telegram.failing.clear();
  await runAssistantOnce(start());
  assert.deepEqual(telegram.sent.map(({ chatId }) => chatId), ["-1001"]);
});

// ---- Attachments ----

function changeStore(root: string, statement: string, values: string[]): void {
  const database = new DatabaseSync(join(root, "knowledge.sqlite"));
  try {
    database.prepare(statement).run(...values);
  } finally {
    database.close();
  }
}

test("a file that cannot be downloaded now is fetched later, and nobody waits for it", async () => {
  const { telegram, start, texts, log } = bench();
  const file = telegram.holdFile("plan.md", Buffer.from("the garden plan"));
  telegram.message(family, wife, {
    document: { file_id: file, file_name: "plan.md" },
    caption: "our plan",
  });
  telegram.mention(family, wife, "help");
  telegram.failing.add("getFile");
  await runAssistantOnce(start());
  assert.equal(telegram.sent.length, 1);
  assert.ok(!texts("-500").includes("our plan"));
  telegram.failing.clear();
  await runAssistantOnce(start());
  assert.ok(texts("-500").includes("the garden plan"), texts("-500").join("|"));
  assert.equal(telegram.sent.length, 1);
  assert.equal(outcomes(log).filter((line) => line === "message waiting").length, 1);
});

test("after a day without the file its caption is kept", async () => {
  const { root, telegram, start, texts, log, waiting } = bench();
  telegram.message(family, wife, {
    document: { file_id: "f", file_name: "plan.md" },
    caption: "our plan",
  });
  telegram.failing.add("getFile");
  await runAssistantOnce(start());
  changeStore(root, "UPDATE assistant_requests SET created_at = ?", [
    new Date(Date.now() - 25 * 60 * 60 * 1_000).toISOString(),
  ]);
  await runAssistantOnce(start());
  assert.deepEqual(texts("-500"), ["our plan"]);
  assert.deepEqual(waiting(), []);
  assert.equal(outcomes(log).at(-1), "message failed");
});

test("a file sent to the bot is fetched later and answered once", async () => {
  const { telegram, start, texts, log, waiting } = bench();
  const file = telegram.holdFile("plan.md", Buffer.from("the garden plan"));
  telegram.message(ownerChat, owner, {
    document: { file_id: file, file_name: "plan.md" },
    caption: "our plan",
  });
  telegram.failing.add("getFile");
  await runAssistantOnce(start());
  assert.equal(telegram.sent.length, 0);
  assert.deepEqual(texts("100"), []);
  assert.equal(log.at(-1)?.outcome, "waiting");
  assert.notEqual(log.at(-1)?.reason, "FileUnreachableError");
  telegram.failing.clear();
  await runAssistantOnce(start());
  assert.ok(texts("100").includes("the garden plan"));
  assert.equal(telegram.sent.length, 1);
  assert.match(telegram.sent[0]?.text ?? "", /Captured document/);
  assert.deepEqual(waiting(), []);
});

test("whoever sent a file is told when it could not be fetched for a while", async () => {
  const { root, telegram, start, log, waiting } = bench();
  telegram.message(ownerChat, owner, {
    document: { file_id: "f", file_name: "plan.md" },
  });
  telegram.failing.add("getFile");
  await runAssistantOnce(start());
  changeStore(root, "UPDATE assistant_requests SET created_at = ?", [
    new Date(Date.now() - 11 * 60 * 1_000).toISOString(),
  ]);
  await runAssistantOnce(start());
  assert.match(telegram.sent[0]?.text ?? "", /not stored/);
  assert.deepEqual(waiting(), []);
  assert.equal(outcomes(log).at(-1), "message error");
  assert.ok(log.at(-1)?.reason);
});

test("recordings stored without a transcription are transcribed once there is one", async () => {
  const { root, telegram, start } = bench();
  const spoken = (name: string): { voice: { file_id: string } } => ({
    voice: { file_id: telegram.holdFile(name, Buffer.concat([wavBytes(), Buffer.from(name)])) },
  });
  telegram.message(family, wife, spoken("one"));
  telegram.message(ownerChat, owner, spoken("two"));
  await runAssistantOnce(start());
  assert.deepEqual(statesIn(root), ["pending", "pending"]);
  assert.equal(telegram.sent.length, 1);
  const transcription = inlineTranscription(root, fakeAudioOptions(root, "buy rice"));
  await runAssistantOnce(start({ transcription }));
  assert.deepEqual(statesIn(root), ["ready", "ready"]);
  assert.equal(telegram.sent.length, 1);
});

test("a recording whose transcription breaks is not called lost, and the log says why", async () => {
  const { root, telegram, start, log } = bench();
  const transcription = {
    run: () => Promise.reject(new TypeError("the words of the chat")),
  };
  const voice = { file_id: telegram.holdFile("voice", wavBytes()) };
  telegram.message(ownerChat, owner, { voice });
  await runAssistantOnce(start({ transcription }));
  assert.deepEqual(statesIn(root), ["pending"]);
  assert.match(telegram.sent[0]?.text ?? "", /^Captured audio .*transcription failed/);
  assert.deepEqual(
    log.map(({ event, outcome, reason }) => [event, outcome, reason]),
    [["message", "error", "TypeError"]],
  );
});

test("a file that is refused for good is logged as an error", async () => {
  const { telegram, start, log } = bench();
  telegram.refusing.add("getFile");
  telegram.message(ownerChat, owner, { document: { file_id: "f", file_name: "a.md" } });
  telegram.message(family, wife, { document: { file_id: "f", file_name: "a.md" } });
  await runAssistantOnce(start());
  assert.deepEqual(outcomes(log).sort(), ["message error", "message failed"]);
  assert.ok(log.every(({ reason }) => reason !== undefined));
});

test("the folder of the cursor and of the files on their way is closed to others", async () => {
  const { root, telegram, start } = bench();
  telegram.message(ownerChat, owner, { text: "help" });
  await runAssistantOnce(start());
  const modeOf = (path: string): number => statSync(join(root, path)).mode & 0o777;
  assert.equal(modeOf("telegram"), 0o700);
  assert.equal(modeOf(join("telegram", "cursor.json")), 0o600);
});

test("a voice message is stored first and transcribed after a restart", async () => {
  const { root, telegram, start, memory } = bench();
  const scope = ChatScope.of({ channel: "telegram", chatId: "-500" });
  const voice = { file_id: telegram.holdFile("voice", wavBytes()) };
  telegram.message(family, wife, { voice });
  let release = (): void => undefined;
  const running = runAssistantOnce(
    start({
      transcription: {
        run: () =>
          new Promise((_, reject) => {
            release = () =>
              reject(Object.assign(new Error("full"), { code: "ENOSPC" }));
          }),
      },
    }),
  );
  await until(() => statesIn(root).length === 1, "the recording is stored");
  await until(() => createRequestQueue(root).lanes().includes("transcription"), "queued");
  await delay(20);
  release();
  await running;
  await runAssistantOnce(
    start({
      transcription: inlineTranscription(root, fakeAudioOptions(root, "buy lentils")),
    }),
  );
  assert.equal(memory.search(scope, '"lentils"').length, 1);
  assert.deepEqual(telegram.sent, []);
});

test("a full disk does not mark a recording as failed", async () => {
  const { root, telegram, start } = bench();
  telegram.message(family, wife, {
    voice: { file_id: telegram.holdFile("voice", wavBytes()) },
  });
  const options = fakeAudioOptions(root, "unused");
  options.transcriber.runProcess = () => {
    throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
  };
  await runAssistantOnce(start({ transcription: inlineTranscription(root, options) }));
  assert.deepEqual(statesIn(root), ["pending"]);
});

// ---- The running loop ----

test("a lost connection is logged and waited out", async () => {
  const { telegram, start, log, texts } = bench();
  const pauses: number[] = [];
  let stopped = false;
  telegram.failing.add("getUpdates");
  telegram.message(family, wife, { text: "said during the outage" });
  const running = runAssistant(
    start({
      sleep: (milliseconds) => {
        pauses.push(milliseconds);
        if (pauses.length === 3) {
          telegram.failing.clear();
        }
        return Promise.resolve();
      },
    }),
    { stop: () => stopped },
  );
  await until(() => texts("-500").length === 1, "the message is stored");
  stopped = true;
  await running;
  assert.deepEqual(pauses, [1_000, 2_000, 4_000]);
  assert.deepEqual(outcomes(log).slice(0, 3), Array(3).fill("poll error"));
  assert.ok(!JSON.stringify(log).includes(fakeToken));
});

test("a reminder is delivered while a poll is waiting, and a stop ends both", async () => {
  const { root, telegram, start } = bench();
  createReminderStore(root).add({
    source: "1/1",
    workspace: { channel: "telegram", chatId: "-500" },
    authorId: "100",
    text: "book the hotel",
    dueAt: "2026-12-24T16:00:00.000Z",
    timeZone: "Europe/Kyiv",
  });
  const stopping = new AbortController();
  const deps = start({
    clock: new FakeClock("2026-12-24T16:00:00.000Z"),
    signal: stopping.signal,
  });
  const running = runAssistant({
    ...deps,
    provider: {
      ...deps.provider,
      poll: (_, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        }),
    },
  });
  try {
    await until(() => telegram.sent.length === 1, "the reminder is sent");
  } finally {
    stopping.abort();
    await running;
  }
  assert.match(telegram.sent[0]?.text ?? "", /book the hotel/);
});

test("a refused poll ends the assistant with the reason", async () => {
  const { telegram, start } = bench();
  telegram.refusing.add("getUpdates");
  await assert.rejects(runAssistant(start()), /getUpdates/);
});

test("a stop lets the current answer finish and leaves the rest for the next start", async () => {
  const { telegram, start, synthesis, memory, waiting } = bench();
  memory.save(ChatScope.of({ channel: "telegram", chatId: "-500" }), {
    messageId: "1",
    text: "the budget is 600",
    sentAt: "2026-12-01T10:00:00Z",
  });
  const stopping = new AbortController();
  telegram.mention(family, wife, "first budget?");
  telegram.mention(family, wife, "second budget?");
  await runAssistant(
    start({
      models: onlyLocal({
        ...synthesis.provider,
        synthesize: (request) => {
          stopping.abort();
          return synthesis.provider.synthesize(request);
        },
      }),
      signal: stopping.signal,
    }),
  );
  assert.equal(telegram.sent.length, 1);
  assert.deepEqual(waiting(), ["telegram:-500"]);
  await runAssistantOnce(start());
  assert.equal(telegram.sent.length, 2);
});

// Ctrl+C reaches every program of the terminal, whisper included.
for (const [name, chat] of [
  ["sent to the bot", ownerChat],
  ["overheard in a group", family],
] as const) {
  test(`a stop during the transcription of a voice message ${name} is made up for`, async () => {
    const { root, telegram, start, log } = bench();
    const file = telegram.holdFile("voice.ogg", wavBytes());
    telegram.message(chat, owner, { voice: { file_id: file } });
    const audio = fakeAudioOptions(root, "buy rice");
    const stopping = new AbortController();
    const interrupted = inlineTranscription(root, {
      ...audio,
      transcriber: {
        ...audio.transcriber,
        runProcess: () => {
          stopping.abort();
          return { status: null, stderr: "" };
        },
      },
    });
    await runAssistant(
      start({ transcription: interrupted, signal: stopping.signal }),
    );
    assert.equal(telegram.sent.length, 0);
    assert.match(outcomes(log).at(-1) ?? "", /waiting$/);

    await runAssistantOnce(
      start({ transcription: inlineTranscription(root, audio) }),
    );
    assert.deepEqual(statesIn(root), ["ready"]);
    assert.equal(telegram.sent.length, chat === ownerChat ? 1 : 0);
    assert.ok(telegram.sent.every(({ text }) => text.includes("transcribed")));
  });
}

test("a voice message to the bot is transcribed after a crash cut that short", async () => {
  const { root, telegram, start } = bench();
  const file = telegram.holdFile("voice.ogg", wavBytes());
  telegram.message(ownerChat, owner, { voice: { file_id: file } });
  const audio = fakeAudioOptions(root, "buy rice");
  let isStarted = false;
  // The process that dies here never hears of its transcription again.
  void runAssistantOnce(
    start({
      transcription: {
        run: () => {
          isStarted = true;
          return new Promise(() => undefined);
        },
      },
    }),
  );
  await until(() => isStarted, "the transcription starts");
  assert.deepEqual(statesIn(root), ["pending"]);
  await runAssistantOnce(
    start({ transcription: inlineTranscription(root, audio) }),
  );
  assert.deepEqual(statesIn(root), ["ready"]);
  assert.match(telegram.sent[0]?.text ?? "", /transcribed/);
});
