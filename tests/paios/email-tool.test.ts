import * as assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { handleEmail } from "../../src/paios/actions/email.js";
import { handleBriefTime } from "../../src/paios/brief/brief-time.js";
import { createBriefSchedule } from "../../src/paios/brief/schedule.js";
import { createChatMemory } from "../../src/paios/knowledge/chat-memory.js";
import { createPeople, MissingGrantError, type Grant } from "../../src/paios/people/people.js";
import { processMessage, type AssistantDeps } from "../../src/paios/telegram/assistant.js";
import { createChatRegistry } from "../../src/paios/telegram/chat-registry.js";
import type { InboundMessage } from "../../src/paios/telegram/messaging.js";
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

const inPrivate: Partial<InboundMessage> = {
  workspace: { channel: "telegram", chatId: "100" },
  chatType: "private",
  senderId: "100",
};
const inFamily: Partial<InboundMessage> = {
  workspace: { channel: "telegram", chatId: "-500" },
  chatType: "shared",
  senderId: "100",
};

interface Bench {
  root: string;
  email: FakeEmail;
  clock: FakeClock;
  say: (text: string, where: Partial<InboundMessage>) => Promise<{ text: string; failure?: string }>;
}

/** The model names the request, then fills in the form of the tool. */
function bench(request: string, form: unknown = {}, isConnected = true): Bench {
  const root = mkdtempSync(join(tmpdir(), "paios-email-"));
  roots.push(root);
  const email = new FakeEmail();
  const clock = new FakeClock("2027-01-12T06:00:00.000Z");
  const synthesis = fakeSynthesis("600", (_text, schema) =>
    "request" in schema.properties ? { request } : form,
  );
  const deps: AssistantDeps = {
    dataRoot: root,
    tempRoot: join(root, "tmp"),
    provider: new FakeAssistantProvider([]),
    models: onlyLocal(synthesis.provider),
    memory: createChatMemory(root),
    chats: createChatRegistry(root),
    people: createPeople(root, { ownerId: "100" }),
    timeZone: "Europe/Kyiv",
    clock,
    sleep: () => Promise.resolve(),
    ...(isConnected ? { email } : {}),
  };
  let count = 0;
  return {
    root,
    email,
    clock,
    say: (text, where) =>
      processMessage(inboundFor("text", { messageId: String(++count), text, ...where }), deps),
  };
}

const trip = {
  from: "School <office@school.example>",
  subject: "Trip on Friday",
  receivedAt: "2027-01-12T01:00:00.000Z",
};

test("the owner gets the unread email of the last day in the private chat", async () => {
  const { email, say } = bench("email");
  assert.match((await say("any new email?", inPrivate)).text, /No unread email/);
  email.unread.push(trip);
  const { text } = await say("any new email?", inPrivate);
  assert.match(text, /^Unread email from the last 24 hours:\n• Trip on Friday — School </);
  assert.equal(email.calls.at(-1), "2027-01-11T06:00:00.000Z");
});

test("email is counted beyond the first ten", async () => {
  const { email, say } = bench("email");
  email.unread.push(...Array.from({ length: 12 }, () => trip));
  assert.match((await say("any new email?", inPrivate)).text, /…and 2 more\.$/);
});

test("email is read neither for a shared chat nor for a person without permission", async () => {
  const { email, say } = bench("email");
  email.unread.push(trip);
  assert.match((await say("any new email?", inFamily)).text, /only in a private chat/);
  assert.match(
    (await say("any new email?", { ...inPrivate, senderId: "333" })).text,
    /Email is not permitted for you/,
  );
  assert.deepEqual(email.calls, []);
  await assert.rejects(
    handleEmail({ capability: "email" } as unknown as Grant<"email">, { isPrivate: true }, {
      email,
      clock: new FakeClock("2027-01-12T06:00:00.000Z"),
    }),
    MissingGrantError,
  );
});

test("email that is away or not connected is said so", async () => {
  const away = bench("email");
  away.email.isReachable = false;
  assert.deepEqual(await away.say("any new email?", inPrivate), {
    text: "Email could not be read: The email cannot be reached.",
    failure: "The email cannot be reached.",
  });
  const absent = bench("email", {}, false);
  assert.match((await absent.say("any new email?", inPrivate)).text, /No email is connected/);
});

const set = { action: "set", time: "06:45", time_words: "at 06:45" };
const timeOf = ({ root }: Bench): string => createBriefSchedule(root).read().time;

test("the brief time changes for the owner in the private chat alone", async () => {
  const world = bench("brief", set);
  const words = "send the brief at 06:45";
  assert.match((await world.say(words, inFamily)).text, /ask me there/);
  assert.match((await world.say(words, { ...inPrivate, senderId: "333" })).text, /not permitted/);
  assert.match(
    (await world.say(words, { ...inFamily, chatType: "private" })).text,
    /ask me there/,
  );
  assert.equal(timeOf(world), "07:30");
  assert.match((await world.say(words, inPrivate)).text, /now comes at 06:45 every day/);
  assert.equal(timeOf(world), "06:45");
});

test("a permission that nobody gave does not change the brief time", async () => {
  const world = bench("brief");
  await assert.rejects(
    handleBriefTime(
      { capability: "manage permissions" } as unknown as Grant<"manage permissions">,
      "send the brief at 06:45",
      {
        schedule: createBriefSchedule(world.root),
        synthesis: fakeSynthesis("600", () => set).provider,
        clock: world.clock,
        timeZone: "Europe/Kyiv",
      },
    ),
    MissingGrantError,
  );
  assert.equal(timeOf(world), "07:30");
});

for (const [claim, form, words] of [
  ["a time nobody named", set, "send the brief earlier"],
  ["a time that the words do not say", { ...set, time_words: "at 07:15" }, "send the brief at 07:15"],
  ["no time", { action: "set" }, "change the brief time"],
  ["a time that does not exist", { ...set, time: "25:00", time_words: "25:00" }, "send the brief at 25:00"],
] as const) {
  test(`${claim} leads to a question and changes nothing`, async () => {
    const world = bench("brief", form);
    assert.match((await world.say(words, inPrivate)).text, /At what time should the brief come/);
    assert.equal(timeOf(world), "07:30");
  });
}

test("the owner is told the brief time and what else cannot be changed", async () => {
  assert.match(
    (await bench("brief", { action: "show" }).say("when is the brief?", inPrivate)).text,
    /comes at 07:30 every day \(Europe\/Kyiv\)/,
  );
  assert.match(
    (await bench("brief", { action: "other" }).say("stop the brief", inPrivate)).text,
    /only tell or change the time/,
  );
});

test("the confirmation tells when the next brief comes", async () => {
  // It is 08:00.
  const late = bench("brief", { action: "set", time: "09:00", time_words: "09:00" });
  createBriefSchedule(late.root).settle("2027-01-11");
  assert.match((await late.say("brief at 09:00", inPrivate)).text, /comes today\.$/);
  const passed = bench("brief", set);
  createBriefSchedule(passed.root).settle("2027-01-11");
  assert.match((await passed.say("brief at 06:45", inPrivate)).text, /follows now\.$/);
  const done = bench("brief", set);
  createBriefSchedule(done.root).settle("2027-01-12");
  assert.match((await done.say("brief at 06:45", inPrivate)).text, /comes tomorrow\.$/);
});
