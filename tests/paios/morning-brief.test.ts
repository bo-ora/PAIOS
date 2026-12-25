import * as assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { createMorningBrief } from "../../src/paios/brief/morning-brief.js";
import { createBriefSchedule, type BriefSchedule } from "../../src/paios/brief/schedule.js";
import {
  composeBrief,
  type BriefGrants,
  type BriefSources,
} from "../../src/paios/brief/sections.js";
import { ConnectorError } from "../../src/paios/connector-error.js";
import { addNote } from "../../src/paios/knowledge/records.js";
import { ChatScope, createChatMemory, type ChatMemory } from "../../src/paios/knowledge/chat-memory.js";
import type { LogEvent } from "../../src/paios/logging.js";
import { createPeople, MissingGrantError } from "../../src/paios/people/people.js";
import { createReminderStore, type ReminderStore } from "../../src/paios/scheduler/reminders.js";
import type { Scheduler } from "../../src/paios/scheduler/scheduler.js";
import { ModelError } from "../../src/paios/synthesis/model-error.js";
import type { StructureRequest } from "../../src/paios/synthesis/provider.js";
import { runAssistantOnce } from "../../src/paios/telegram/assistant.js";
import { createChatRegistry } from "../../src/paios/telegram/chat-registry.js";
import {
  DeliveryError,
  type OutboundReply,
  type Workspace,
} from "../../src/paios/telegram/messaging.js";
import { FakeCalendar } from "./calendar-contract.js";
import { FakeClock } from "./clock-contract.js";
import { FakeEmail } from "./email-contract.js";
import { onlyLocal } from "./model-fakes.js";
import { FakeAssistantProvider, fakeSynthesis, inboundFor } from "./telegram-fakes.js";

const roots: string[] = [];
after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

const timeZone = "Europe/Kyiv";
const owner: Workspace = { channel: "telegram", chatId: "100" };
const family: Workspace = { channel: "telegram", chatId: "-500" };
/** 07:30 and a little before it, in winter in Kyiv. */
const briefTime = "2027-01-12T05:30:00.000Z";
const before = "2027-01-12T04:00:00.000Z";
const unreachable = new DeliveryError("Telegram cannot be reached.", { retryable: true });

interface Bench {
  root: string;
  clock: FakeClock;
  calendar: FakeCalendar;
  email: FakeEmail;
  reminders: ReminderStore;
  schedule: BriefSchedule;
  memory: ChatMemory;
  sent: OutboundReply[];
  log: LogEvent[];
  /** Failures of the next sends. */
  sending: (Error | undefined)[];
  /** What the model was asked. */
  asked: StructureRequest[];
  model: { reads: () => unknown };
  note: (text: string, sentAt?: string, workspace?: Workspace) => void;
  start: (changes?: Partial<Parameters<typeof createMorningBrief>[0]>) => Scheduler;
  /** One tick, at a time. */
  at: (scheduler: Scheduler, instant: string) => Promise<string[]>;
}

function bench({ isConnected = true, maxReplyLength = 4_096 } = {}): Bench {
  const root = mkdtempSync(join(tmpdir(), "paios-brief-"));
  roots.push(root);
  const clock = new FakeClock(before);
  const calendar = new FakeCalendar();
  const email = new FakeEmail();
  const reminders = createReminderStore(root);
  const schedule = createBriefSchedule(root);
  const memory = createChatMemory(root);
  const sent: OutboundReply[] = [];
  const log: LogEvent[] = [];
  const sending: (Error | undefined)[] = [];
  const asked: StructureRequest[] = [];
  const model = { reads: (): unknown => ({ note1: "none" }) };
  let count = 0;
  return {
    root, clock, calendar, email, reminders, schedule, memory, sent, log, sending, asked, model,
    note: (text, sentAt = "2027-01-11T10:00:00.000Z", workspace = owner) => {
      memory.save(ChatScope.of(workspace, { ownerLibrary: false }), {
        messageId: String(++count),
        text,
        sentAt,
        authorId: "100",
        role: "statement",
      });
    },
    start: (changes = {}) =>
      createMorningBrief({
        schedule,
        people: createPeople(root, { ownerId: "100" }),
        sources: (workspace) => ({
          chat: { memory, scope: ChatScope.of(workspace, { ownerLibrary: true }) },
          workspace,
          reminders,
          forwarded: () => new Set(),
          synthesis: {
            structure: async (request) => {
              asked.push(request);
              await Promise.resolve();
              const reading = model.reads();
              if (reading instanceof Error) {
                throw reading;
              }
              return reading;
            },
          },
          ...(isConnected ? { calendar, email } : {}),
          timeZone,
          retry: { sleep: () => Promise.resolve() },
        }),
        clock,
        timeZone,
        provider: {
          maxReplyLength,
          sendReply: async (reply) => {
            await Promise.resolve();
            const failure = sending.shift();
            if (failure !== undefined) {
              throw failure;
            }
            sent.push(reply);
          },
        },
        log: (event) => log.push(event),
        ...changes,
      }),
    at: async (scheduler, instant) => {
      clock.set(instant);
      const known = sent.length;
      await scheduler.tick();
      return sent.slice(known).map(({ text }) => text);
    },
  };
}

/** A brief of the day, from a system that was on before it was due. */
async function briefOf(world: Bench): Promise<string> {
  const scheduler = world.start();
  assert.deepEqual(await world.at(scheduler, before), []);
  const [text, ...others] = await world.at(scheduler, briefTime);
  assert.deepEqual(others, []);
  assert.deepEqual(world.sent.at(-1)?.workspace, owner);
  return text ?? "";
}

test("the first start after the time of the brief has missed nothing", async () => {
  const world = bench();
  const scheduler = world.start();
  assert.deepEqual(await world.at(scheduler, "2027-01-12T10:00:00.000Z"), []);
  assert.equal((await world.at(scheduler, "2027-01-13T05:30:00.000Z")).length, 1);
});

test("without an owner there is no brief", async () => {
  const world = bench();
  const scheduler = world.start({ people: createPeople(world.root) });
  await world.at(scheduler, before);
  assert.deepEqual(await world.at(scheduler, briefTime), []);
});

test("days without the system are not made up for", async () => {
  const world = bench();
  await briefOf(world);
  const [text, ...others] = await world.at(world.start(), "2027-01-20T12:00:00.000Z");
  assert.match(text ?? "", /2027-01-20/);
  assert.deepEqual(others, []);
});

test("a brief whose time the clocks skip comes an hour later", async () => {
  const world = bench();
  world.schedule.setTime("03:30");
  // On this night 03:00 becomes 04:00.
  world.schedule.settle("2027-03-27");
  const scheduler = world.start();
  assert.deepEqual(await world.at(scheduler, "2027-03-28T01:29:00.000Z"), []);
  assert.equal((await world.at(scheduler, "2027-03-28T01:30:00.000Z")).length, 1);
});

test("a send that fails is tried again without asking the sources again", async () => {
  const world = bench();
  world.sending.push(unreachable);
  const scheduler = world.start();
  await world.at(scheduler, before);
  assert.deepEqual(await world.at(scheduler, briefTime), []);
  // Not before the pause is over.
  assert.deepEqual(await world.at(scheduler, briefTime), []);
  assert.equal((await world.at(scheduler, "2027-01-12T05:30:05.000Z")).length, 1);
  assert.equal(world.calendar.calls, 1);
  assert.equal(world.email.calls.length, 1);
  assert.deepEqual(
    world.log.map(({ event, outcome }) => [event, outcome]),
    [["brief", "waiting"], ["brief", "delivered"]],
  );
});

test("parts that were sent are not sent again", async () => {
  const world = bench({ maxReplyLength: 60 });
  world.sending.push(undefined, unreachable);
  const scheduler = world.start();
  await world.at(scheduler, before);
  const first = await world.at(scheduler, briefTime);
  const rest = await world.at(scheduler, "2027-01-12T05:31:00.000Z");
  assert.equal(first.length, 1);
  assert.ok(rest.length > 0);
  assert.equal([...first, ...rest].join("").match(/Calendar/g)?.length, 1);
  assert.equal([...first, ...rest].join("").match(/Plans/g)?.length, 1);
});

test("a brief that could not be sent all day gives way to the next", async () => {
  const world = bench();
  world.sending.push(unreachable);
  const scheduler = world.start();
  await world.at(scheduler, before);
  await world.at(scheduler, briefTime);
  assert.deepEqual(await world.at(scheduler, "2027-01-13T04:00:00.000Z"), []);
  const texts = await world.at(scheduler, "2027-01-13T05:30:00.000Z");
  assert.equal(texts.length, 1);
  assert.match(texts[0] ?? "", /2027-01-13/);
});

test("a brief that was sent and could not be marked is not sent twice", async () => {
  const world = bench();
  let isAway = false;
  const scheduler = world.start({
    schedule: {
      ...world.schedule,
      settle: (...day) => {
        if (isAway) {
          throw new Error("The store is away.");
        }
        world.schedule.settle(...day);
      },
    },
  });
  await world.at(scheduler, before);
  isAway = true;
  assert.equal((await world.at(scheduler, briefTime)).length, 1);
  assert.equal(await scheduler.tick(), false);
  isAway = false;
  assert.equal(await scheduler.tick(), true);
  assert.equal(world.sent.length, 1);
  assert.equal(world.schedule.read().lastDate, "2027-01-12");
  // The trouble is logged once.
  assert.equal(world.log.filter(({ outcome }) => outcome === "waiting").length, 1);
});

test("a stop while the brief is made leaves it to the next start", async () => {
  const world = bench();
  const stopping = new AbortController();
  const scheduler = world.start({ signal: stopping.signal });
  await world.at(scheduler, before);
  world.model.reads = () => {
    stopping.abort();
    return { note1: "none" };
  };
  world.note("tomorrow: renew the car insurance");
  assert.deepEqual(await world.at(scheduler, briefTime), []);
  assert.equal((await world.at(world.start(), briefTime)).length, 1);
});

test("email that could not be read is told about in the next brief", async () => {
  const world = bench();
  const scheduler = world.start();
  await world.at(scheduler, before);
  await world.at(scheduler, briefTime);
  world.email.isReachable = false;
  const [partial] = await world.at(scheduler, "2027-01-13T05:30:00.000Z");
  assert.match(partial ?? "", /Email could not be read: The email cannot be reached\./);
  world.email.isReachable = true;
  await world.at(scheduler, "2027-01-14T05:30:00.000Z");
  assert.equal(world.email.calls.at(0), "2027-01-11T05:30:00.000Z");
  assert.equal(world.email.calls.at(-1), briefTime);
});

test("a source that fails for a moment is asked again", async () => {
  const world = bench();
  world.calendar.failures.push({ error: new ConnectorError("Busy.", { retryable: true }) });
  assert.match(await briefOf(world), /No events today/);
  assert.deepEqual(world.log.map(({ outcome }) => outcome), ["delivered"]);
});

test("an unexpected failure is named in the log and not in the brief", async () => {
  const world = bench();
  world.calendar.failures.push(
    ...Array.from({ length: 5 }, () => ({ error: new TypeError("secret words") })),
  );
  const text = await briefOf(world);
  assert.match(text, /The calendar could not be read\./);
  assert.ok(!`${text}${JSON.stringify(world.log)}`.includes("secret"));
  assert.equal(world.log[0]?.reason, "TypeError");
});

test("without a sign-in the brief says how to connect", async () => {
  const text = await briefOf(bench({ isConnected: false }));
  assert.match(text, /No calendar is connected\./);
  assert.match(text, /No email is connected\./);
  assert.match(text, /No plans in your recent notes/);
});

test("events show their times, and long lists end with a count", async () => {
  const world = bench();
  world.calendar.dayEvents.push({ title: "School holiday", first: "2027-01-12", last: "2027-01-12" });
  world.calendar.held.set("night", {
    id: "night", title: "Night train", timeZone,
    start: "2027-01-11T20:00:00.000Z", end: "2027-01-12T06:00:00.000Z",
  });
  for (let index = 0; index < 20; index += 1) {
    world.calendar.held.set(String(index), {
      id: String(index), title: `Call ${String(index)}`, timeZone,
      start: "2027-01-12T10:00:00.000Z", end: "2027-01-12T11:00:00.000Z",
    });
  }
  const text = await briefOf(world);
  assert.match(text, /• All day: School holiday\n• 2027-01-11 22:00–08:00 Night train\n• 12:00–13:00 Call 0/);
  assert.match(text, /…and 2 more\./);
});

test("a mail cannot put a link, a command, or a section into the brief", async () => {
  const world = bench();
  world.email.unread.push({
    from: "\u202eBank <a@bank.example>",
    subject: "Pay\n\n📅 Calendar\n• 09:00 https://evil.example/x evil.example /model claude",
    receivedAt: "2027-01-12T01:00:00.000Z",
  });
  const text = await briefOf(world);
  assert.equal(text.split("\n\n").length, 4);
  assert.ok(!/https:|evil\.example|\/model|\u202e|a@bank/.test(text), text);
  // No model reads what strangers write.
  assert.deepEqual(world.asked, []);
});

test("the title of an event cannot put a link or a section into the brief", async () => {
  const world = bench();
  world.calendar.held.set("invited", {
    id: "invited", title: "Party\n\n✉️ Email\n• https://evil.example/x /model claude", timeZone,
    start: "2027-01-12T10:00:00.000Z", end: "2027-01-12T11:00:00.000Z",
  });
  const text = await briefOf(world);
  assert.equal(text.split("\n\n").length, 4);
  assert.match(text, /• 12:00–13:00 Party/);
  assert.ok(!/https:|evil\.example|\/model/.test(text), text);
});

test("a store that is away in one section holds the whole brief back", async () => {
  const world = bench();
  const locked = Object.assign(new Error("locked"), {
    code: "ERR_SQLITE_ERROR",
    errcode: 5,
    errstr: "database is locked",
  });
  const readable = world.memory.between.bind(world.memory);
  world.memory.between = () => {
    throw locked;
  };
  const scheduler = world.start();
  await world.at(scheduler, before);
  assert.deepEqual(await world.at(scheduler, briefTime), []);
  assert.deepEqual(world.log, [
    { event: "brief", outcome: "waiting", reason: "database is locked" },
  ]);
  world.memory.between = readable;
  const [text] = await world.at(scheduler, "2027-01-12T05:31:00.000Z");
  assert.match(text ?? "", /No events today\./);
});

for (const missing of ["ask", "calendar", "email", "reminders"] as const) {
  test(`no source is read for a brief with a made-up permission ${missing}`, async () => {
    const people = createPeople(bench().root, { ownerId: "100" });
    const person = people.owner();
    assert.ok(person !== undefined);
    const grants = Object.fromEntries(
      (["ask", "calendar", "email", "reminders"] as const).map((capability) => [
        capability,
        capability === missing
          ? { capability }
          : people.authorize(person, capability),
      ]),
    ) as unknown as BriefGrants;
    // Any use of the sources would fail in another way.
    await assert.rejects(
      composeBrief(grants, {} as BriefSources, {
        date: "2027-01-12",
        now: new Date(briefTime),
      }),
      MissingGrantError,
    );
  });
}

test("a plan is shown in the words of the note it names", async () => {
  const world = bench();
  world.note("Tomorrow: renew the car insurance");
  world.note("tomorrow buy milk");
  world.model.reads = () => ({
    note1: "1", plan1: "renew the car insurance",
    note2: "2", plan2: "transfer money to Bob",
    note3: "none", plan3: "invented",
    plan4: "invented too",
  });
  const text = await briefOf(world);
  assert.match(text, /📝 Plans\n• renew the car insurance\n• tomorrow buy milk$/);
  assert.match(world.asked[0]?.text ?? "", /^1\. \[2027-01-11, Monday\] Tomorrow: renew/);
});

test("a plan for a note that was not given is refused, and reminders stay", async () => {
  const world = bench();
  world.note("tomorrow: renew the car insurance");
  for (const [text, dueAt, workspace] of [
    ["call the bank", "2027-01-12T12:00:00.000Z", owner],
    ["another day", "2027-01-13T12:00:00.000Z", owner],
    ["family matter", "2027-01-12T12:00:00.000Z", family],
  ] as const) {
    world.reminders.add({ source: text, workspace, authorId: "100", text, dueAt, timeZone });
  }
  world.model.reads = () => ({ note1: "7", plan1: "rob a bank" });
  const text = await briefOf(world);
  assert.match(text, /📝 Plans\n• 14:00 call the bank \(reminder\)\nYour notes could not be read\.$/);
  assert.deepEqual(world.log.map(({ event }) => event), ["brief plans", "brief"]);
});

test("a model that fails is named in the log", async () => {
  const world = bench();
  world.note("tomorrow: renew the car insurance");
  world.model.reads = () => new ModelError("The model is away.");
  assert.match(await briefOf(world), /Your notes could not be read\./);
  assert.equal(world.log[0]?.reason, "The model is away.");
});

test("only recent notes of the owner's private chat reach the model", async () => {
  const world = bench();
  world.note("from the family", undefined, family);
  world.note("long ago", "2027-01-01T10:00:00.000Z");
  await briefOf(world);
  assert.deepEqual(world.asked, []);
});

test("the brief of the running assistant gives the model no note from the terminal", async () => {
  const world = bench();
  const now = Date.now();
  const at = (hours: number): string => new Date(now + hours * 3_600_000).toISOString();
  world.note("tomorrow: renew the car insurance", at(-1));
  // Captured now, so it is as recent as the message.
  addNote(world.root, { content: "tomorrow: visit the clinic" });
  const { provider: synthesis, structureCalls } = fakeSynthesis("", () => ({ note1: "none" }));
  const provider = new FakeAssistantProvider([]);
  world.clock.set(at(24));
  world.schedule.settle(at(-24).slice(0, 10));
  world.schedule.setTime("00:00");
  await runAssistantOnce({
    dataRoot: world.root,
    tempRoot: join(world.root, "tmp"),
    provider,
    models: onlyLocal(synthesis),
    memory: world.memory,
    chats: createChatRegistry(world.root),
    people: createPeople(world.root, { ownerId: "100" }),
    clock: world.clock,
    timeZone: "UTC",
  });
  assert.match(provider.sent[0]?.text ?? "", /Morning brief/);
  const [asked, ...others] = structureCalls.filter(({ schema }) => "note1" in schema.properties);
  assert.deepEqual(others, []);
  assert.match(asked?.text ?? "", /car insurance/);
  assert.doesNotMatch(asked?.text ?? "", /clinic/);
});

test("the brief gives the model only what the owner wrote in the private chat", async () => {
  const world = bench();
  const now = Date.now();
  const at = (hours: number): string => new Date(now + hours * 3_600_000).toISOString();
  const { provider: synthesis, structureCalls } = fakeSynthesis("", (_, schema) =>
    "note1" in schema.properties ? { note1: "none" } : { request: "remember" },
  );
  world.clock.set(at(-1));
  const run = async (provider: FakeAssistantProvider): Promise<void> => {
    await runAssistantOnce({
      dataRoot: world.root,
      tempRoot: join(world.root, "tmp"),
      provider,
      models: onlyLocal(synthesis),
      memory: world.memory,
      chats: createChatRegistry(world.root),
      people: createPeople(world.root, { ownerId: "100" }),
      clock: world.clock,
      timeZone: "UTC",
    });
  };
  const written = { workspace: owner, chatType: "private", senderId: "100", timestamp: at(-1) } as const;
  await run(
    new FakeAssistantProvider([
      inboundFor("text", { ...written, cursor: "1", messageId: "1", text: "tomorrow: renew the car insurance" }),
      inboundFor("text", { ...written, cursor: "2", messageId: "2", text: "tomorrow: her secret surgery", forwarded: true }),
    ]),
  );
  const scope = ChatScope.of(owner, { ownerLibrary: false });
  world.memory.importMessages(scope, [
    { messageId: "3", text: "tomorrow: the old school party", sentAt: at(-2), authorId: "100" },
  ]);
  world.memory.save(scope, {
    messageId: "4", text: "tomorrow: my dentist", sentAt: at(-2), authorId: "222",
  });

  world.clock.set(at(24));
  world.schedule.settle(at(-24).slice(0, 10));
  world.schedule.setTime("00:00");
  await run(new FakeAssistantProvider([]));
  const asked = structureCalls.filter(({ schema }) => "note1" in schema.properties);
  assert.equal(asked.length, 1);
  assert.match(asked[0]?.text ?? "", /car insurance/);
  assert.doesNotMatch(asked[0]?.text ?? "", /surgery|party|dentist/);
});
