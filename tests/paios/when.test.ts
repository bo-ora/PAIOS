import * as assert from "node:assert/strict";
import { test } from "node:test";

import { resolveWhen, type WhenParts } from "../../src/paios/actions/when.js";
import { localTime } from "../../src/paios/time-zone.js";

const timeZone = "Europe/Kyiv";
/** Thursday, 24 December 2026, 16:00 in Kyiv. */
const sentAt = "2026-12-24T14:00:00.000Z";

interface Case {
  message: string;
  parts: WhenParts;
  subject?: string;
  sentAt?: string;
  now?: string;
  needsDay?: true;
}

/** The local time found, or "?" and the question. */
function resolve(given: Case): string {
  const when = resolveWhen(given.parts, {
    message: given.message,
    subject: given.subject ?? "",
    sentAt: given.sentAt ?? sentAt,
    now: new Date(given.now ?? given.sentAt ?? sentAt),
    timeZone,
    ...(given.needsDay === undefined ? {} : { needsDay: true }),
  });
  return "at" in when ? localTime(when.at, timeZone) : `? ${when.question}`;
}

const at = (time: string, time_words = `at ${time}`): WhenParts => ({
  time,
  time_words,
});

const understood: [message: string, parts: WhenParts, expected: string][] = [
  ["remind us at 18:00", at("18:00"), "2026-12-24 18:00"],
  ["нагадай о 18:00", at("18:00", "о 18:00"), "2026-12-24 18:00"],
  ["remind us at 9 pm", at("21:00", "at 9 pm"), "2026-12-24 21:00"],
  ["remind us at 18.30", at("18:30", "at 18.30"), "2026-12-24 18:30"],
  ["remind us at 6 pm", at("18:00", "at 6 pm"), "2026-12-24 18:00"],
  ["remind us at 6:15 p.m.", at("18:15", "6:15 p.m."), "2026-12-24 18:15"],
  ["нагадай о 8 вечора", at("20:00", "о 8 вечора"), "2026-12-24 20:00"],
  ["remind us at 8 tonight", { ...at("20:00", "at 8"), day: "today", day_words: "tonight" }, "2026-12-24 20:00"],
  [
    "remind us tomorrow at 9:00",
    { ...at("9:00"), day: "tomorrow", day_words: "tomorrow" },
    "2026-12-25 09:00",
  ],
  [
    "нагадай післязавтра о 7 ранку",
    { ...at("07:00", "о 7 ранку"), day: "day after tomorrow", day_words: "післязавтра" },
    "2026-12-26 07:00",
  ],
  [
    "remind us on Monday at noon",
    { ...at("12:00", "at noon"), day: "monday", day_words: "on Monday" },
    "2026-12-28 12:00",
  ],
  [
    "нагадай у п’ятницю о 10",
    { ...at("10:00", "о 10"), day: "friday", day_words: "у п’ятницю" },
    "2026-12-25 10:00",
  ],
  [
    "remind us on 28 December at 10:00",
    { ...at("10:00"), date: "2026-12-28", day_words: "on 28 December" },
    "2026-12-28 10:00",
  ],
  // The year was not said: the next such day, whatever year the model added.
  [
    "нагадай 5 січня о 10:00",
    { ...at("10:00", "о 10:00"), date: "2026-01-05", day_words: "5 січня" },
    "2027-01-05 10:00",
  ],
  [
    "remind us on December 24, 2027 at 10:00",
    { ...at("10:00"), date: "2027-12-24", day_words: "December 24, 2027" },
    "2027-12-24 10:00",
  ],
  [
    "нагадай 28.12 о 10:00",
    { ...at("10:00", "о 10:00"), date: "12-28", day_words: "28.12" },
    "2026-12-28 10:00",
  ],
  [
    "remind us on 2027-02-03 at 10:00",
    { ...at("10:00"), date: "2027-02-03", day_words: "2027-02-03" },
    "2027-02-03 10:00",
  ],
  [
    "remind us in 20 minutes",
    { in_amount: "20", in_unit: "minutes", time_words: "in 20 minutes" },
    "2026-12-24 16:20",
  ],
  [
    "нагадай через годину",
    { in_amount: "1", in_unit: "hours", time_words: "через годину" },
    "2026-12-24 17:00",
  ],
  [
    "remind us in two hours",
    { in_amount: "2", in_unit: "hours", time_words: "in two hours" },
    "2026-12-24 18:00",
  ],
  [
    "remind us in 2 days at 10:00",
    { ...at("10:00"), in_amount: "2", in_unit: "days", day_words: "in 2 days" },
    "2026-12-26 10:00",
  ],
  [
    "нагадай через тиждень о 10:00",
    { ...at("10:00", "о 10:00"), in_amount: "1", in_unit: "weeks", day_words: "через тиждень" },
    "2026-12-31 10:00",
  ],
];

test("a time that was said is found", () => {
  for (const [message, parts, expected] of understood) {
    assert.equal(resolve({ message, parts }), expected, message);
  }
});

const asked: [why: string, given: Case, question: RegExp][] = [
  ["no time", { message: "remind us tomorrow", parts: { day: "tomorrow", day_words: "tomorrow" } }, /what time/i],
  ["nothing at all", { message: "remind us", parts: {} }, /what time/i],
  ["words that were not said", { message: "remind us later", parts: at("18:00") }, /what time/i],
  ["a time without its words", { message: "remind us at 18:00", parts: { time: "18:00" } }, /what time/i],
  ["a time the words do not bear out", { message: "remind us this evening", parts: at("19:00", "this evening") }, /what time/i],
  ["another hour than the words", { message: "remind us at 18:00", parts: { time: "19:00", time_words: "at 18:00" } }, /what time/i],
  ["morning or evening unsaid", { message: "remind us at 6", parts: at("18:00", "at 6") }, /what time/i],
  ["half an hour off", { message: "нагадай о пів на 8", parts: at("08:00", "о пів на 8") }, /what time/i],
  ["an impossible time", { message: "remind us at 25:00", parts: at("25:00") }, /what time/i],
  ["an impossible day", { message: "remind us on 30 February at 9:00", parts: { ...at("09:00", "at 9:00"), date: "02-30", day_words: "30 February" } }, /which day/i],
  ["a day without its month", { message: "remind us on the 28th at 9:00", parts: { ...at("09:00", "at 9:00"), date: "12-28", day_words: "the 28th" } }, /which day/i],
  ["a day the words do not bear out", { message: "remind us on Friday at 9:00", parts: { ...at("09:00", "at 9:00"), day: "saturday", day_words: "on Friday" } }, /which day/i],
  ["a day the model left out", { message: "remind us tomorrow at 18:00", parts: at("18:00") }, /which day/i],
  ["a date the model left out", { message: "нагадай 28 грудня о 18:00", parts: at("18:00", "о 18:00") }, /which day/i],
  ["a distance the model left out", { message: "remind us in 2 days at 18:00", parts: at("18:00") }, /which day/i],
  ["two days", { message: "remind us today or tomorrow at 18:00", parts: { ...at("18:00"), day: "today", day_words: "today" } }, /which day/i],
  ["a weekday that does not fit the date", { message: "remind us on Monday 25 December at 18:00", parts: { ...at("18:00"), date: "12-25", day_words: "Monday 25 December" } }, /which day/i],
  ["today's weekday", { message: "remind us on Thursday at 18:00", parts: { ...at("18:00"), day: "thursday", day_words: "on Thursday" } }, /which day/i],
  ["next Friday", { message: "remind us next Friday at 18:00", parts: { ...at("18:00"), day: "friday", day_words: "next Friday" } }, /which day/i],
  ["day and month in either order", { message: "remind us on 5/6 at 18:00", parts: { ...at("18:00"), date: "06-05", day_words: "5/6" } }, /which day/i],
  ["half an hour", { message: "remind us in half an hour", parts: { in_amount: "1", in_unit: "hours", time_words: "in half an hour" } }, /what time/i],
  ["an hour and a half", { message: "remind us in an hour and a half", parts: { in_amount: "1", in_unit: "hours", time_words: "in an hour" } }, /what time/i],
  ["another distance than the words", { message: "remind us in 20 minutes", parts: { in_amount: "30", in_unit: "minutes", time_words: "in 20 minutes" } }, /what time/i],
  ...["next month", "next week", "sometime", "on the weekend", "on the 28th", "in January"].map(
    (words): [string, Case, RegExp] => [
      `${words} is not today`,
      { message: `remind us ${words} at 18:00`, parts: at("18:00") },
      /which day/i,
    ],
  ),
  ...["наступного місяця", "колись", "на вихідних", "у січні"].map(
    (words): [string, Case, RegExp] => [
      `${words} is not today`,
      { message: `нагадай ${words} о 18:00`, parts: at("18:00", "о 18:00") },
      /which day/i,
    ],
  ),
  ["a year that was only hinted at", { message: "remind us on 28 December next year at 18:00", parts: { ...at("18:00"), date: "12-28", day_words: "28 December next year" } }, /which day/i],
  ["a weekday and another day of the month", { message: "remind us on Friday the 28th at 18:00", parts: { ...at("18:00"), day: "friday", day_words: "Friday the 28th" } }, /which day/i],
  ["a repeated reminder", { message: "remind us every day at 18:00", parts: at("18:00") }, /repeat/i],
  ["щодня", { message: "нагадуй щодня о 18:00", parts: at("18:00", "о 18:00") }, /repeat/i],
];

test("whatever is missing, unclear, or not borne out leads to a question", () => {
  for (const [why, given, question] of asked) {
    const answer = resolve(given);
    assert.match(answer, /^\? /, `${why}: ${answer}`);
    assert.match(answer, question, why);
  }
});

test("a time that has passed today is asked about, not moved to tomorrow", () => {
  const late = { message: "remind us at 18:00", parts: at("18:00") };
  const passed = /^\? .*2026-12-24 18:00.*passed/;
  assert.match(resolve({ ...late, sentAt: "2026-12-24T16:30:00.000Z" }), passed);
  assert.match(resolve({ ...late, sentAt: "2026-12-24T16:00:00.000Z" }), passed);
  // Sent in time, but read only after the system came back.
  assert.match(resolve({ ...late, now: "2026-12-24T16:20:00.000Z" }), passed);
});

test("days are counted from when the message was sent, not read", () => {
  const given: Case = {
    message: "remind us tomorrow at 9:00",
    parts: { ...at("09:00", "at 9:00"), day: "tomorrow", day_words: "tomorrow" },
    // 23:50 in Kyiv; read ten minutes after midnight.
    sentAt: "2026-12-24T21:50:00.000Z",
    now: "2026-12-24T22:10:00.000Z",
  };
  assert.equal(resolve(given), "2026-12-25 09:00");
});

test("days and numbers in what is to be done are not its time", () => {
  assert.equal(
    resolve({
      message: "remind us at 18:00 to buy 2 gifts for Friday every child wants",
      subject: "buy 2 gifts for Friday every child wants",
      parts: at("18:00"),
    }),
    "2026-12-24 18:00",
  );
});

test("a day that must be named is asked for, together with a missing time", () => {
  assert.match(
    resolve({ message: "add dentist at 18:00", parts: at("18:00"), needsDay: true }),
    /^\? On which day\?/,
  );
  assert.match(
    resolve({ message: "add dentist next month", parts: {}, needsDay: true }),
    /^\? On which day and at what time\?/,
  );
  assert.match(
    resolve({
      message: "add dentist tomorrow",
      parts: { day: "tomorrow", day_words: "tomorrow" },
      needsDay: true,
    }),
    /^\? At what time\?/,
  );
  // A distance from now names the day as well.
  assert.equal(
    resolve({
      message: "add a call in 2 hours",
      parts: { in_amount: "2", in_unit: "hours", time_words: "in 2 hours" },
      needsDay: true,
    }),
    "2026-12-24 18:00",
  );
});
