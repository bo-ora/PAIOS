import * as assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { handleCalendar } from "../../src/paios/actions/calendar.js";
import { ConnectorError } from "../../src/paios/connector-error.js";
import type { Grant } from "../../src/paios/people/people.js";
import {
  createPeople,
  MissingGrantError,
} from "../../src/paios/people/people.js";
import { RequestNotReadError } from "../../src/paios/telegram/requests.js";
import { FakeCalendar } from "./calendar-contract.js";
import { FakeClock } from "./clock-contract.js";
import { fakeSynthesis } from "./telegram-fakes.js";

const root = mkdtempSync(join(tmpdir(), "paios-calendar-tool-"));
after(() => {
  rmSync(root, { recursive: true, force: true });
});
const people = createPeople(root, { ownerId: "100" });
const sentAt = "2026-12-24T10:00:00.000Z";

const words = "add dentist on 12 January at 09:30 for an hour";
const reading = {
  action: "add",
  title: "dentist",
  date: "01-12",
  day_words: "on 12 January",
  time: "09:30",
  time_words: "at 09:30",
  length_words: "for an hour",
};

/** The same reading, with one field left out as a model leaves it out. */
const without = (field: keyof typeof reading): unknown =>
  Object.fromEntries(Object.entries(reading).filter(([name]) => name !== field));

type Reply = Awaited<ReturnType<typeof handleCalendar>>;

function bench(): {
  calendar: FakeCalendar;
  pauses: number[];
  say: (
    text: string,
    read: unknown,
    extra?: { source?: string; grant?: unknown; isConnected?: boolean },
  ) => Promise<Reply>;
  modelCalls: () => number;
} {
  const calendar = new FakeCalendar();
  const pauses: number[] = [];
  const owners = people.authorize(people.identify("100"), "calendar");
  let count = 0;
  let calls = 0;
  return {
    calendar,
    pauses,
    modelCalls: () => calls,
    say: (
      text,
      read,
      { source = `message ${String(++count)}`, grant = owners, isConnected = true } = {},
    ) =>
      handleCalendar(
        grant as Grant<"calendar">,
        { words: text, source, channel: "telegram", sentAt },
        {
          ...(isConnected ? { calendar } : {}),
          clock: new FakeClock(sentAt),
          timeZone: "Europe/Kyiv",
          retry: {
            sleep: (milliseconds) => {
              pauses.push(milliseconds);
              return Promise.resolve();
            },
          },
          synthesis: fakeSynthesis("", () => {
            calls += 1;
            if (read instanceof Error) {
              throw read;
            }
            return read;
          }).provider,
        },
      ),
  };
}

test("an event is created and confirmed with its date, both times, and zone", async () => {
  const { calendar, say } = bench();
  assert.deepEqual(await say(words, reading), {
    text: "Added to the calendar: Dentist, 2027-01-12 09:30–10:30 (Europe/Kyiv).",
  });
  const [event] = [...calendar.held.values()];
  assert.equal(event?.title, "Dentist");
  assert.equal(event.start, "2027-01-12T07:30:00.000Z");
  assert.equal(event.end, "2027-01-12T08:30:00.000Z");
  assert.match(event.id, /^[0-9a-f]{64}$/);
});

test("without a length it lasts an hour, and an end on another day is dated", async () => {
  const { say } = bench();
  const noLength = without("length_words");
  assert.match((await say("add dentist on 12 January at 09:30", noLength)).text, /09:30–10:30/);
  assert.match(
    (
      await say("add party on 12 January at 23:00 for 3 hours", {
        ...reading,
        title: "party",
        time: "23:00",
        time_words: "at 23:00",
        length_words: "for 3 hours",
      })
    ).text,
    /2027-01-12 23:00–2027-01-13 02:00/,
  );
});

test("a message handled twice creates one event, two messages create two", async () => {
  const { calendar, say } = bench();
  const first = await say(words, reading, { source: "same" });
  assert.deepEqual(await say(words, reading, { source: "same" }), first);
  assert.equal(calendar.held.size, 1);
  await say(words, reading);
  assert.equal(calendar.held.size, 2);
});

test("a missing part leads to a question, and nothing is created", async () => {
  const { calendar, say } = bench();
  const untitled = without("title");
  assert.match((await say(words, untitled)).text, /what.*called\?/i);
  assert.match((await say(words, { ...reading, title: "ransom" })).text, /what.*called\?/i);
  assert.match(
    (await say("add dentist sometime next month", { action: "add", title: "dentist" })).text,
    /which day and at what time\?/i,
  );
  assert.match(
    (await say("add dentist at 09:30", { action: "add", title: "dentist", time: "09:30", time_words: "at 09:30" })).text,
    /which day\?/i,
  );
  assert.equal(calendar.calls, 0);
});

test("what it cannot do yet is said, and the calendar is not touched", async () => {
  const { calendar, say } = bench();
  const { text, failure } = await say("what is on tomorrow?", { action: "other" });
  assert.match(text, /only add/);
  assert.equal(failure, undefined);
  assert.equal(calendar.calls, 0);
});

test("without a connected calendar no model is asked", async () => {
  const { say, modelCalls } = bench();
  assert.match((await say(words, reading, { isConnected: false })).text, /not created.*no calendar is connected/i);
  assert.equal(modelCalls(), 0);
});

test("a lost answer is tried again and leaves one event", async () => {
  const { calendar, pauses, say } = bench();
  calendar.failures.push({
    error: new ConnectorError("No answer.", { retryable: true, mayHaveHappened: true }),
    created: true,
  });
  const reply = await say(words, reading);
  assert.match(reply.text, /^Added/);
  assert.equal(reply.failure, undefined);
  assert.equal(calendar.held.size, 1);
  assert.equal(pauses.length, 1);
});

test("a failure is reported with its reason, and only tried again if that may help", async () => {
  const { calendar, pauses, say } = bench();
  calendar.failures.push({ error: new ConnectorError("Sign in again.", { retryable: false }) });
  const final = await say(words, reading);
  assert.match(final.text, /was not created.*Sign in again\./);
  assert.equal(final.failure, "Sign in again.");
  assert.equal(pauses.length, 0);

  calendar.isReachable = false;
  const away = await say(words, reading);
  assert.match(away.text, /was not created/);
  assert.equal(away.failure, "The calendar cannot be reached.");
  assert.equal(pauses.length, 4);
  assert.equal(calendar.held.size, 0);
});

test("one uncertain try is enough not to claim that nothing was created", async () => {
  const { calendar, say } = bench();
  calendar.failures.push(
    { error: new ConnectorError("No answer.", { retryable: true, mayHaveHappened: true }), created: true },
    { error: new ConnectorError("Refused.", { retryable: false }) },
  );
  const { text, failure } = await say(words, reading);
  assert.doesNotMatch(text, /not created/);
  assert.match(text, /check the calendar/);
  assert.equal(failure, "Refused.");
});

test("a failure of the model is not one of the calendar", async () => {
  const { calendar, say } = bench();
  await assert.rejects(say(words, new Error("down")), RequestNotReadError);
  assert.equal(calendar.calls, 0);
});

test("only a grant for the calendar opens it", async () => {
  const { calendar, say } = bench();
  const guest = people.authorize(people.identify("300"), "calendar");
  for (const grant of [
    null,
    guest,
    { person: people.identify("100"), capability: "calendar" },
    people.authorize(people.identify("100"), "reminders"),
  ]) {
    await assert.rejects(say(words, reading, { grant }), MissingGrantError);
  }
  assert.equal(calendar.calls, 0);
});
