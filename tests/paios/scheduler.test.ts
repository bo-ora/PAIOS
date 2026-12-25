import * as assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import type { LogEvent } from "../../src/paios/logging.js";
import { systemClock, type Clock } from "../../src/paios/scheduler/clock.js";
import {
  createReminderStore,
  type NewReminder,
  type Reminder,
  type ReminderStore,
} from "../../src/paios/scheduler/reminders.js";
import {
  createScheduler,
  runScheduler,
  type Scheduler,
  type SchedulerDeps,
} from "../../src/paios/scheduler/scheduler.js";
import { createChatRegistry } from "../../src/paios/telegram/chat-registry.js";
import {
  DeliveryError,
  type OutboundReply,
  type Workspace,
} from "../../src/paios/telegram/messaging.js";
import { clockContract, FakeClock } from "./clock-contract.js";

const roots: string[] = [];
after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

const family: Workspace = { channel: "telegram", chatId: "-500" };
const friends: Workspace = { channel: "telegram", chatId: "-600" };
const due = "2026-12-24T16:00:00.000Z";
const minute = 60_000;

interface Bench {
  root: string;
  clock: FakeClock;
  reminders: ReminderStore;
  sent: OutboundReply[];
  texts: () => string[];
  log: LogEvent[];
  failing: Map<string, Error>;
  provider: SchedulerDeps["provider"];
  add: (text: string, extra?: Partial<NewReminder>) => Reminder;
  start: () => Scheduler;
  states: () => string[];
}

function bench(now = due): Bench {
  const root = mkdtempSync(join(tmpdir(), "paios-scheduler-"));
  roots.push(root);
  const clock = new FakeClock(now);
  const reminders = createReminderStore(root);
  const sent: OutboundReply[] = [];
  const log: LogEvent[] = [];
  /** What sending to a chat fails with. */
  const failing = new Map<string, Error>();
  const provider = {
    maxReplyLength: 100,
    sendReply: async (reply: OutboundReply) => {
      await Promise.resolve();
      const failure = failing.get(reply.workspace.chatId);
      if (failure !== undefined) {
        throw failure;
      }
      sent.push(reply);
    },
  };
  let count = 0;
  const add = (text: string, extra: Partial<NewReminder> = {}): Reminder =>
    reminders.add({
      source: `source ${String(++count)}`,
      workspace: family,
      authorId: "100",
      text,
      dueAt: due,
      timeZone: "Europe/Kyiv",
      ...extra,
    });
  const start = (): Scheduler =>
    createScheduler({ reminders, clock, provider, log: (event) => log.push(event) });
  const states = (): string[] => {
    const database = new DatabaseSync(join(root, "knowledge.sqlite"));
    try {
      return database
        .prepare("SELECT text, state FROM reminders ORDER BY internal_id")
        .all()
        .map((row) => `${String(row.text)}: ${String(row.state)}`);
    } finally {
      database.close();
    }
  };
  const texts = (): string[] => sent.map(({ text }) => text);
  return { root, clock, reminders, sent, texts, log, failing, provider, add, start, states };
}

const clocks: [string, Clock, (milliseconds: number) => Promise<void>][] = [];
const fake = new FakeClock(due);
clocks.push(["the system clock", systemClock, (ms) => delay(ms)]);
clocks.push([
  "the fake clock",
  fake,
  (ms) => {
    fake.advance(ms);
    return Promise.resolve();
  },
]);
for (const [name, clock, pass] of clocks) {
  for (const { claim, check } of clockContract) {
    test(`${name} ${claim}`, () => check(clock, pass));
  }
}

test("a reminder is sent when it is due, once, and not before", async () => {
  const { clock, add, start, sent, states } = bench("2026-12-24T15:59:59.000Z");
  add("book the hotel");
  const scheduler = start();
  await scheduler.tick();
  assert.equal(sent.length, 0);
  assert.deepEqual(states(), ["book the hotel: scheduled"]);
  clock.advance(1_000);
  await scheduler.tick();
  await scheduler.tick();
  await start().tick();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0]?.workspace, family);
  assert.match(sent[0]?.text ?? "", /book the hotel/);
  assert.doesNotMatch(sent[0]?.text ?? "", /was due/);
  assert.deepEqual(states(), ["book the hotel: delivered"]);
});

test("it goes to the topic it was set in", async () => {
  const { add, start, sent } = bench();
  add("book the hotel", { workspace: { ...family, threadId: "7" } });
  await start().tick();
  assert.deepEqual(sent[0]?.workspace, { ...family, threadId: "7" });
});

test("a late reminder says when it was due, in the zone it was set in", async () => {
  const { clock, add, start, texts } = bench();
  add("book the hotel", { timeZone: "America/New_York" });
  clock.advance(20 * minute);
  await start().tick();
  assert.match(texts()[0] ?? "", /book the hotel[^]*was due at 2026-12-24 11:00/);
});

test("a long reminder is sent in parts", async () => {
  const { add, start, texts } = bench();
  add("word ".repeat(50).trim());
  await start().tick();
  assert.ok(texts().length > 1);
  assert.ok(texts().every((text) => text.length <= 100));
});

test("a chat that cannot be reached holds up no other", async () => {
  const { clock, add, start, failing, texts, states, log } = bench();
  failing.set("-500", new Error("the network is down: secret"));
  add("book the hotel");
  add("call the friends", { workspace: friends });
  const scheduler = start();
  await scheduler.tick();
  assert.equal(texts().length, 1);
  assert.deepEqual(states(), ["book the hotel: scheduled", "call the friends: delivered"]);
  failing.clear();
  clock.advance(2 * minute);
  await scheduler.tick();
  assert.match(texts()[1] ?? "", /book the hotel/);
  assert.deepEqual(
    log.map(({ outcome, workspace }) => `${outcome} ${String(workspace)}`).sort(),
    [
      "delivered telegram:-500",
      "delivered telegram:-600",
      "waiting telegram:-500",
    ],
  );
  const written = JSON.stringify(log);
  assert.ok(!written.includes("hotel") && !written.includes("secret"), written);
});

test("tries grow apart while a chat cannot be reached, and are logged once", async () => {
  const { clock, add, reminders, log } = bench();
  add("book the hotel");
  let tries = 0;
  const scheduler = createScheduler({
    reminders,
    clock,
    provider: {
      maxReplyLength: 100,
      sendReply: () => {
        tries += 1;
        return Promise.reject(new DeliveryError("busy", { retryable: true }));
      },
    },
    log: (event) => log.push(event),
  });
  for (let second = 0; second < 600; second += 5) {
    await scheduler.tick();
    clock.advance(5_000);
  }
  assert.ok(tries >= 8 && tries <= 20, String(tries));
  assert.equal(log.length, 1);
});

test("a refused reminder is given up only after a day", async () => {
  const { clock, add, start, failing, states, log } = bench();
  // The chat may have moved to a new id, and the notice of that is on its way.
  failing.set("-500", new DeliveryError("Forbidden", { retryable: false }));
  add("book the hotel");
  const scheduler = start();
  await scheduler.tick();
  assert.deepEqual(states(), ["book the hotel: scheduled"]);
  clock.advance(24 * 60 * minute);
  await scheduler.tick();
  assert.deepEqual(states(), ["book the hotel: undeliverable"]);
  assert.deepEqual(log.at(-1), {
    event: "reminder",
    outcome: "undeliverable",
    workspace: "telegram:-500",
    reason: "Forbidden",
  });
});

test("a lost connection never makes a reminder undeliverable", async () => {
  const { clock, add, start, failing, states, texts } = bench();
  failing.set("-500", new Error("offline"));
  add("book the hotel");
  const scheduler = start();
  await scheduler.tick();
  clock.advance(7 * 24 * 60 * minute);
  await scheduler.tick();
  assert.deepEqual(states(), ["book the hotel: scheduled"]);
  failing.clear();
  clock.advance(2 * minute);
  await scheduler.tick();
  assert.match(texts()[0] ?? "", /was due at 2026-12-24 18:00/);
});

/** What SQLite throws while another process holds the store, without the wait. */
function locked(): Error {
  return Object.assign(new Error("database is locked"), {
    code: "ERR_SQLITE_ERROR",
    errcode: 5,
    errstr: "database is locked",
  });
}

test("a locked store is waited out and logged once", async () => {
  const { reminders, clock, provider, add, texts, log } = bench();
  add("book the hotel");
  let isLocked = true;
  const scheduler = createScheduler({
    reminders: {
      ...reminders,
      due: (now) => {
        if (isLocked) {
          throw locked();
        }
        return reminders.due(now);
      },
    },
    clock,
    provider,
    log: (event) => log.push(event),
  });
  assert.equal(await scheduler.tick(), false);
  assert.equal(await scheduler.tick(), false);
  assert.deepEqual(log, [
    { event: "reminders", outcome: "waiting", reason: "database is locked" },
  ]);
  isLocked = false;
  assert.equal(await scheduler.tick(), true);
  assert.equal(texts().length, 1);
});

test("a reminder that was sent but not marked is only marked", async () => {
  const { reminders, clock, provider, add, texts, states } = bench();
  add("book the hotel");
  let isLocked = true;
  const scheduler = createScheduler({
    reminders: {
      ...reminders,
      settle: (...settled) => {
        if (isLocked) {
          throw locked();
        }
        reminders.settle(...settled);
      },
    },
    clock,
    provider,
  });
  assert.equal(await scheduler.tick(), false);
  assert.deepEqual(states(), ["book the hotel: scheduled"]);
  isLocked = false;
  await scheduler.tick();
  assert.equal(texts().length, 1);
  assert.deepEqual(states(), ["book the hotel: delivered"]);
});

test("a part that was sent is not sent again after a failure", async () => {
  const { clock, add, reminders } = bench();
  add("word ".repeat(30).trim());
  const texts: string[] = [];
  let calls = 0;
  const scheduler = createScheduler({
    reminders,
    clock,
    provider: {
      maxReplyLength: 100,
      sendReply: ({ text }) => {
        calls += 1;
        if (calls === 2) {
          return Promise.reject(new Error("offline"));
        }
        texts.push(text);
        return Promise.resolve();
      },
    },
  });
  await scheduler.tick();
  clock.advance(2 * minute);
  await scheduler.tick();
  assert.equal(texts.join(" ").match(/word/g)?.length, 30);
});

test("a reminder cancelled while the tick runs is not sent", async () => {
  const { add, reminders, clock, states } = bench();
  add("first");
  const second = add("second");
  const texts: string[] = [];
  await createScheduler({
    reminders,
    clock,
    provider: {
      maxReplyLength: 100,
      sendReply: ({ text }) => {
        texts.push(text);
        reminders.cancel([second.id], "cancelling");
        return Promise.resolve();
      },
    },
  }).tick();
  assert.equal(texts.length, 1);
  assert.deepEqual(states(), ["first: delivered", "second: cancelled"]);
});

test("ticks do not overlap", async () => {
  const { add, start, texts } = bench();
  add("book the hotel");
  const scheduler = start();
  await Promise.all([scheduler.tick(), scheduler.tick()]);
  assert.equal(texts().length, 1);
});

test("the timer ticks until it is told to stop", async () => {
  const { clock, add, start, texts } = bench("2026-12-24T15:00:00.000Z");
  add("book the hotel");
  const stopping = new AbortController();
  const running = runScheduler(start(), stopping.signal, 1);
  await delay(20);
  assert.equal(texts().length, 0);
  clock.set(due);
  for (let wait = 0; texts().length === 0 && wait < 500; wait += 1) {
    await delay(2);
  }
  stopping.abort();
  await running;
  assert.equal(texts().length, 1);
});

// ---- The store ----

test("one message sets one reminder, however often it is handled", () => {
  const { add, reminders } = bench();
  const first = add("book the hotel", { source: "42" });
  const again = add("book another hotel", { source: "42" });
  assert.equal(again.id, first.id);
  assert.equal(again.text, "book the hotel");
  assert.equal(reminders.bySource("telegram", "42")?.id, first.id);
  assert.equal(reminders.scheduled(family).length, 1);
});

test("a chat and a topic see only their own reminders, the earliest first", () => {
  const { add, reminders } = bench();
  add("later", { dueAt: "2026-12-25T16:00:00.000Z" });
  add("sooner");
  add("theirs", { workspace: friends });
  add("in a topic", { workspace: { ...family, threadId: "7" } });
  const texts = (workspace: Workspace): string[] =>
    reminders.scheduled(workspace).map(({ text }) => text);
  assert.deepEqual(texts(family), ["sooner", "later"]);
  assert.deepEqual(texts(friends), ["theirs"]);
  assert.deepEqual(texts({ ...family, threadId: "7" }), ["in a topic"]);
});

test("a delivered reminder can no longer be cancelled", async () => {
  const { add, reminders, start, states } = bench();
  const { id } = add("book the hotel");
  await start().tick();
  reminders.cancel([id], "later");
  assert.deepEqual(states(), ["book the hotel: delivered"]);
  assert.deepEqual(reminders.cancelledBy("telegram", "later"), []);
});

test("reminders move with their chat", async () => {
  const { root, add, reminders, start, sent } = bench();
  const chats = createChatRegistry(root);
  chats.activate(family);
  add("book the hotel", { source: "42", workspace: { ...family, threadId: "7" } });
  add("theirs", { workspace: friends, dueAt: "2027-01-01T00:00:00.000Z" });
  chats.migrate(family, "-100500");
  assert.equal(reminders.bySource("telegram", "42")?.workspace.chatId, "-100500");
  await start().tick();
  assert.deepEqual(sent.map(({ workspace }) => workspace), [
    { channel: "telegram", chatId: "-100500", threadId: "7" },
  ]);
});

test("reminders end when the bot is removed from their chat", async () => {
  const { root, add, start, sent, states } = bench();
  const chats = createChatRegistry(root);
  chats.activate(family);
  add("book the hotel");
  add("theirs", { workspace: friends });
  chats.deactivate(family);
  await start().tick();
  assert.deepEqual(states(), ["book the hotel: cancelled", "theirs: delivered"]);
  assert.deepEqual(sent.map(({ workspace }) => workspace.chatId), ["-600"]);
});
