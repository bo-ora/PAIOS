import * as assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { handleReminders } from "../../src/paios/actions/reminders.js";
import {
  createPeople,
  Grant,
  MissingGrantError,
  type People,
} from "../../src/paios/people/people.js";
import {
  createReminderStore,
  type ReminderStore,
} from "../../src/paios/scheduler/reminders.js";
import type { Workspace } from "../../src/paios/telegram/messaging.js";
import { RequestNotReadError } from "../../src/paios/telegram/requests.js";
import { FakeClock } from "./clock-contract.js";
import { fakeSynthesis } from "./telegram-fakes.js";

const roots: string[] = [];
after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

const family: Workspace = { channel: "telegram", chatId: "-500" };
const friends: Workspace = { channel: "telegram", chatId: "-600" };
const sentAt = "2026-12-24T14:00:00.000Z";

const setting = {
  action: "set",
  what: "book the hotel",
  time: "18:00",
  time_words: "at 18:00",
};

interface Bench {
  reminders: ReminderStore;
  people: People;
  clock: FakeClock;
  say: (
    words: string,
    reading: unknown,
    extra?: { source?: string; workspace?: Workspace },
  ) => Promise<string>;
  /** Asks for a reminder today at this time. */
  set: (text: string, time: string, workspace?: Workspace) => Promise<string>;
  /** What is scheduled in a chat, the earliest first. */
  texts: (workspace?: Workspace) => string[];
  /** How often the model was asked. */
  calls: () => number;
}

function bench(): Bench {
  const root = mkdtempSync(join(tmpdir(), "paios-reminder-tool-"));
  roots.push(root);
  const reminders = createReminderStore(root);
  const people = createPeople(root, { ownerId: "100" });
  const grant = people.authorize(people.identify("100"), "reminders");
  assert.ok(grant instanceof Grant);
  const clock = new FakeClock(sentAt);
  let count = 0;
  let calls = 0;
  /** What the assistant answers when the model reads the words as given. */
  const say = (
    words: string,
    reading: unknown,
    { source = `message ${String(++count)}`, workspace = family } = {},
  ): Promise<string> =>
    handleReminders(
      grant,
      { words, source, workspace, authorId: "100", sentAt },
      {
        reminders,
        clock,
        timeZone: "Europe/Kyiv",
        synthesis: fakeSynthesis("", () => {
          calls += 1;
          if (reading instanceof Error) {
            throw reading;
          }
          return reading;
        }).provider,
      },
    );
  const texts = (workspace = family): string[] =>
    reminders.scheduled(workspace).map(({ text }) => text);
  const set = (text: string, time: string, workspace = family): Promise<string> =>
    say(
      `remind us at ${time} to ${text}`,
      { action: "set", what: text, time, time_words: `at ${time}` },
      { workspace },
    );
  return { reminders, people, clock, say, set, texts, calls: () => calls };
}

test("a reminder is set and confirmed with its time and zone", async () => {
  const { reminders, say } = bench();
  const reply = await say("remind us at 18:00 to book the hotel", setting);
  assert.match(reply, /2026-12-24 18:00 \(Europe\/Kyiv\).*book the hotel/);
  assert.deepEqual(
    reminders.scheduled(family).map(({ text, dueAt, timeZone }) => ({ text, dueAt, timeZone })),
    [{ text: "book the hotel", dueAt: "2026-12-24T16:00:00.000Z", timeZone: "Europe/Kyiv" }],
  );
});

test("the reminder keeps the person's own spelling", async () => {
  const { say, texts } = bench();
  await say("Remind us at 18:00 to call  Aunt O’Neil", {
    ...setting,
    what: "call aunt o'neil",
  });
  assert.deepEqual(texts(), ["call Aunt O’Neil"]);
});

test("a missing part leads to a question, and nothing is set", async () => {
  const { say, texts } = bench();
  const noText = { action: "set", time: setting.time, time_words: setting.time_words };
  assert.match(await say("remind us at 18:00", noText), /remind you of\?/);
  assert.match(
    await say("remind us at 18:00 of that", { ...setting, what: "pay the ransom" }),
    /remind you of\?/,
  );
  assert.match(
    await say("remind us to book the hotel", { action: "set", what: "book the hotel" }),
    /what time\?/i,
  );
  assert.deepEqual(texts(), []);
});

test("a time that has passed is asked about", async () => {
  const { clock, say, texts } = bench();
  clock.set("2026-12-24T16:10:00.000Z");
  assert.match(
    await say("remind us at 18:00 to book the hotel", setting),
    /already passed/,
  );
  assert.deepEqual(texts(), []);
});

test("a request handled again sets nothing more and asks no model", async () => {
  const { clock, say, texts, calls } = bench();
  const words = "remind us at 18:00 to book the hotel";
  const first = await say(words, setting, { source: "42" });
  // The crash lasted until after the reminder was due.
  clock.set("2026-12-24T17:00:00.000Z");
  assert.equal(await say(words, setting, { source: "42" }), first);
  assert.equal(calls(), 1);
  assert.equal(texts().length, 1);
});

test("the list shows this chat's reminders only", async () => {
  const { say, set } = bench();
  await set("book the hotel", "18:00");
  await set("call the bank", "17:00");
  await set("wrap the secret gift", "19:00", friends);
  const reply = await say("what reminders do we have?", { action: "list" });
  assert.match(reply, /2026-12-24 17:00[^\n]*call the bank\n[^\n]*2026-12-24 18:00[^\n]*book the hotel/);
  assert.doesNotMatch(reply, /secret/);
  assert.match(
    await say("what reminders?", { action: "list" }, { workspace: { ...family, threadId: "7" } }),
    /no reminders/i,
  );
});

test("a reminder is cancelled by its words, its time, or as the only one", async () => {
  const { say, set, texts } = bench();
  const cancel = (words: string, what?: string): Promise<string> =>
    say(words, { action: "cancel", ...(what === undefined ? {} : { what }) });
  await set("book the hotel", "18:00");
  await set("call the bank", "17:00");
  assert.match(await cancel("cancel the hotel reminder", "the hotel reminder"), /cancelled.*book the hotel/i);
  assert.deepEqual(texts(), ["call the bank"]);
  await set("book a table", "20:00");
  assert.match(await cancel("cancel the 17:00 reminder", "17:00"), /call the bank/);
  assert.deepEqual(texts(), ["book a table"]);
  assert.match(await cancel("cancel the reminder"), /book a table/);
  assert.deepEqual(texts(), []);
  assert.match(await cancel("cancel the reminder"), /no reminders/i);
});

test("an inflected word still finds its reminder", async () => {
  const { say, set, texts } = bench();
  await set("забронювати готель", "18:00");
  assert.equal(texts().length, 1);
  await say("скасуй нагадування щодо готелю", { action: "cancel", what: "нагадування щодо готелю" });
  assert.deepEqual(texts(), []);
});

test("a time that no reminder has cancels nothing", async () => {
  const { say, set, texts } = bench();
  await set("book the hotel", "18:00");
  const reply = await say("cancel the 18:05 reminder", { action: "cancel", what: "18:05" });
  assert.match(reply, /no reminder/i);
  assert.deepEqual(texts(), ["book the hotel"]);
});

test("what fits several reminders, none, or was not said cancels nothing", async () => {
  const { say, set, texts } = bench();
  await set("book the hotel", "18:00");
  await set("pay for the hotel", "19:00");
  const cancel = (words: string, what?: string): Promise<string> =>
    say(words, { action: "cancel", ...(what === undefined ? {} : { what }) });
  assert.match(await cancel("cancel the hotel reminder", "hotel"), /which one[^]*book the hotel[^]*pay for the hotel/i);
  assert.match(await cancel("cancel a reminder"), /which one/i);
  assert.match(await cancel("cancel the flight reminder", "flight"), /no reminder[^]*book the hotel/i);
  assert.match(await cancel("cancel the flight reminder", "book the hotel"), /which one/i);
  // "boot" is not "book".
  assert.match(await cancel("cancel the boot reminder", "boot"), /no reminder/i);
  assert.equal(texts().length, 2);
});

test("the only reminder is not cancelled in place of one that was named", async () => {
  const { say, set, texts } = bench();
  await set("book the hotel", "18:00");
  const cancel = (words: string, what?: string): Promise<string> =>
    say(words, { action: "cancel", ...(what === undefined ? {} : { what }) });
  // The zone is Europe/Kyiv, but the reminder says nothing of the city.
  assert.match(await cancel("cancel the Kyiv reminder", "Kyiv"), /no reminder/i);
  assert.match(await cancel("cancel the dentist reminder"), /which one[^]*book the hotel/i);
  assert.match(await cancel("cancel the dentist reminder", "reminder"), /which one/i);
  assert.match(await cancel("скасуй нагадування про лікаря"), /which one/i);
  assert.deepEqual(texts(), ["book the hotel"]);
  assert.match(await cancel("Please cancel this reminder."), /cancelled.*book the hotel/i);
  await set("book the hotel", "18:00");
  assert.match(await cancel("скасуй це нагадування, будь ласка"), /cancelled.*book the hotel/i);
});

test("a reminder of another chat cannot be found or cancelled", async () => {
  const { say, set, texts } = bench();
  await set("wrap the secret gift", "19:00", friends);
  const reply = await say("cancel the gift reminder", { action: "cancel", what: "gift" });
  assert.doesNotMatch(reply, /secret/);
  assert.deepEqual(texts(friends), ["wrap the secret gift"]);
});

test("a cancellation handled again says the same and cancels nothing more", async () => {
  const { say, set, texts } = bench();
  await set("book the hotel", "18:00");
  await set("call the bank", "17:00");
  const cancel = (): Promise<string> =>
    say("cancel the hotel reminder", { action: "cancel", what: "hotel" }, { source: "42" });
  const first = await cancel();
  await set("pay for the hotel", "19:00");
  assert.equal(await cancel(), first);
  assert.deepEqual(texts(), ["call the bank", "pay for the hotel"]);
});

test("a model that is down or answers nonsense changes nothing", async () => {
  const { say, texts } = bench();
  const readings: unknown[] = [
    new Error("down"),
    {},
    { action: "cancel all" },
    { ...setting, chat_id: "-600" },
    { ...setting, what: "x".repeat(2_000) },
    { ...setting, time: 18 },
  ];
  for (const reading of readings) {
    await assert.rejects(
      say("remind us at 18:00 to book the hotel", reading),
      RequestNotReadError,
    );
  }
  assert.deepEqual(texts(), []);
});

test("the tool runs only with a grant for reminders", async () => {
  const { people, reminders, clock } = bench();
  const ask = people.authorize(people.identify("100"), "ask");
  const { provider, structureCalls } = fakeSynthesis("", () => setting);
  await assert.rejects(
    handleReminders(
      ask as unknown as Grant<"reminders">,
      {
        words: "remind us at 18:00 to book the hotel",
        source: "1",
        workspace: family,
        authorId: "100",
        sentAt,
      },
      { reminders, clock, timeZone: "Europe/Kyiv", synthesis: provider },
    ),
    MissingGrantError,
  );
  assert.equal(structureCalls.length, 0);
  assert.deepEqual(reminders.scheduled(family), []);
});
