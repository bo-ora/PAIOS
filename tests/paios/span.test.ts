import * as assert from "node:assert/strict";
import { test } from "node:test";

import { resolveSpan, type SpanParts } from "../../src/paios/actions/span.js";
import { localTime } from "../../src/paios/time-zone.js";

const timeZone = "Europe/Kyiv";
/** Thursday, 24 December 2026, 16:00 in Kyiv. */
const sentAt = "2026-12-24T14:00:00.000Z";

const tomorrow: SpanParts = { day: "tomorrow", day_words: "tomorrow" };
const завтра: SpanParts = { day: "tomorrow", day_words: "завтра" };
const at = (time: string, time_words: string): SpanParts => ({ time, time_words });

/** The local start and end, or "?" and the question. */
function resolve(message: string, parts: SpanParts, subject = ""): string {
  const span = resolveSpan(parts, {
    message,
    subject,
    sentAt,
    now: new Date(sentAt),
    timeZone,
  });
  return "question" in span
    ? `? ${span.question}`
    : `${localTime(span.start, timeZone)} to ${localTime(span.end, timeZone)}`;
}

const lengths: [words: string, end: string][] = [
  ["", "10:30"],
  ["for an hour", "10:30"],
  ["for 1 hour", "10:30"],
  ["for 2 hours", "11:30"],
  ["for two hours", "11:30"],
  ["for 30 minutes", "10:00"],
  ["for 45 min", "10:15"],
  ["for half an hour", "10:00"],
  ["for an hour and a half", "11:00"],
  ["for one and a half hours", "11:00"],
  ["for 1.5 hours", "11:00"],
  ["for 1 hour 30 minutes", "11:00"],
  ["for 2 hours and 15 minutes", "11:45"],
  ["for 1h30m", "11:00"],
  ["for 2h", "11:30"],
  ["until 10:15", "10:15"],
  ["to 11", "11:00"],
  ["- 10:45", "10:45"],
  ["until 1 pm", "13:00"],
];

test("an event lasts as long as was said, or an hour", () => {
  for (const [words, end] of lengths) {
    assert.equal(
      resolve(`add dentist tomorrow at 9:30 ${words}`, {
        ...tomorrow,
        ...at("09:30", "at 9:30"),
        ...(words === "" ? {} : { length_words: words }),
      }, "dentist"),
      `2026-12-25 09:30 to 2026-12-25 ${end}`,
      words,
    );
  }
});

test("a length is read in Ukrainian", () => {
  for (const [words, end] of [
    ["на годину", "10:30"],
    ["на 2 години", "11:30"],
    ["на п’ять годин", "14:30"],
    ["на пів години", "10:00"],
    ["на півтори години", "11:00"],
    ["на годину з половиною", "11:00"],
    ["на 1 годину 15 хвилин", "10:45"],
    ["на 40 хв", "10:10"],
    ["до 11:00", "11:00"],
  ] as const) {
    assert.equal(
      resolve(`додай лікаря завтра о 9:30 ${words}`, {
        ...завтра,
        ...at("09:30", "о 9:30"),
        length_words: words,
      }),
      `2026-12-25 09:30 to 2026-12-25 ${end}`,
      words,
    );
  }
});

test("a length the model did not mention still counts", () => {
  assert.equal(
    resolve("add dentist tomorrow at 9:30 for 2 hours", { ...tomorrow, ...at("09:30", "at 9:30") }),
    "2026-12-25 09:30 to 2026-12-25 11:30",
  );
});

test("a start and an end are read from one phrase", () => {
  for (const [message, time, time_words, expected] of [
    ["add dentist tomorrow from 9:30 to 10:15", "09:30", "from 9:30 to 10:15", "2026-12-25 09:30 to 2026-12-25 10:15"],
    ["add dentist tomorrow 9:30-10:15", "09:30", "9:30-10:15", "2026-12-25 09:30 to 2026-12-25 10:15"],
    ["add dentist tomorrow from 2 to 3 pm", "14:00", "from 2 to 3 pm", "2026-12-25 14:00 to 2026-12-25 15:00"],
    ["add dentist tomorrow from 2 to 3 pm", "14:00", "from 2", "2026-12-25 14:00 to 2026-12-25 15:00"],
    ["add dentist tomorrow from 11 to 1 pm", "11:00", "from 11 to 1 pm", "2026-12-25 11:00 to 2026-12-25 13:00"],
    ["add dentist tomorrow from 9 am to 2 pm", "09:00", "from 9 am to 2 pm", "2026-12-25 09:00 to 2026-12-25 14:00"],
    ["add a party tomorrow from 22:00 to 1:00", "22:00", "from 22:00 to 1:00", "2026-12-25 22:00 to 2026-12-26 01:00"],
    ["add dentist tomorrow at 9:30 for an hour", "09:30", "at 9:30 for an hour", "2026-12-25 09:30 to 2026-12-25 10:30"],
  ] as const) {
    assert.equal(resolve(message, { ...tomorrow, ...at(time, time_words) }), expected, message);
  }
  assert.equal(
    resolve("додай лікаря завтра з 14 до 15", { ...завтра, ...at("14:00", "з 14 до 15") }),
    "2026-12-25 14:00 to 2026-12-25 15:00",
  );
});

test("an hour of the clock is not a length", () => {
  assert.equal(
    resolve("додай лікаря завтра о 10 годині", { ...завтра, ...at("10:00", "о 10 годині") }),
    "2026-12-25 10:00 to 2026-12-25 11:00",
  );
  assert.equal(
    resolve("add a call in 2 hours", { in_amount: "2", in_unit: "hours", time_words: "in 2 hours" }),
    "2026-12-24 18:00 to 2026-12-24 19:00",
  );
  assert.equal(
    resolve("add dentist on 2027-01-12 at 9:30", { ...at("09:30", "at 9:30"), date: "2027-01-12", day_words: "2027-01-12" }),
    "2027-01-12 09:30 to 2027-01-12 10:30",
  );
});

test("an unclear length leads to a question", () => {
  for (const words of [
    "for a few hours",
    "for a couple of hours",
    "for a quarter of an hour",
    "for three and a half hours",
    "for 0 minutes",
    "for 30 hours",
    "for 2 days",
    "all day",
    "until noon",
    "for an hour or 2 hours",
    "until 11 for 2 hours",
    "until 8:30",
    "and call 30 minutes before",
    "на 2 дні",
    "на кілька годин",
    "весь день",
  ]) {
    assert.match(
      resolve(`add dentist tomorrow at 9:30 ${words}`, { ...tomorrow, ...at("09:30", "at 9:30") }),
      /^\? .*how long/i,
      words,
    );
  }
});

test("an evening as the end makes the hour of the start unclear too", () => {
  assert.match(
    resolve("add dentist tomorrow at 9:30 until the evening", { ...tomorrow, ...at("09:30", "at 9:30") }),
    /^\? /,
  );
});

test("a length only the model understood leads to a question", () => {
  const given = "add dentist tomorrow at 9:30 as long as last time";
  const parts = { ...tomorrow, ...at("09:30", "at 9:30") };
  assert.match(resolve(given, { ...parts, length_words: "as long as last time" }), /how long/i);
  // Words that were not said, or that name the time, are no length.
  for (const length_words of ["for two hours", "at 9:30"]) {
    assert.equal(resolve(given, { ...parts, length_words }), "2026-12-25 09:30 to 2026-12-25 10:30");
  }
});

test("a length inside the title is asked about", () => {
  assert.match(
    resolve("add a 2 hours walk tomorrow at 9:30", { ...tomorrow, ...at("09:30", "at 9:30") }, "2 hours walk"),
    /how long/i,
  );
});

test("an event over several days is asked about", () => {
  assert.match(
    resolve("add a trip 9-10 January at 9:00", { ...at("09:00", "at 9:00"), date: "01-10", day_words: "9-10 January" }, "trip"),
    /^\? /,
  );
});

test("the start must be one that was said", () => {
  // The end of the span is no start.
  assert.match(
    resolve("add dentist tomorrow from 9:30 to 10:30", { ...tomorrow, ...at("10:30", "from 9:30 to 10:30") }),
    /what time/i,
  );
  assert.match(resolve("add dentist at 9:30 for an hour", at("09:30", "at 9:30")), /which day/i);
});

test("an end is counted by the clock of the family when the clocks change", () => {
  // In Kyiv 28 March 2027 has no 03:00 to 04:00.
  assert.equal(
    resolve("add a flight on 2027-03-28 from 2:30 to 4:30", {
      ...at("02:30", "from 2:30 to 4:30"),
      date: "2027-03-28",
      day_words: "2027-03-28",
    }),
    "2027-03-28 02:30 to 2027-03-28 04:30",
  );
});
