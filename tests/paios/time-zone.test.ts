import * as assert from "node:assert/strict";
import { test } from "node:test";

import {
  addDays,
  instantOf,
  isTimeZone,
  localDate,
  localTime,
  startOfDay,
} from "../../src/paios/time-zone.js";
import { findPeriod, periodRange } from "../../src/paios/telegram/period.js";

const kyiv = "Europe/Kyiv";

test("a local date follows the zone, not UTC", () => {
  assert.equal(localDate("2026-11-01T22:30:00.000Z", kyiv), "2026-11-02");
  assert.equal(localDate("2026-11-01T22:30:00.000Z", "UTC"), "2026-11-01");
  assert.equal(
    localDate("2026-11-02T03:00:00.000Z", "America/New_York"),
    "2026-11-01",
  );
});

test("a day starts at local midnight, also when the clocks change", () => {
  const starts = (date: string, zone = kyiv): string =>
    startOfDay(date, zone).toISOString();
  assert.equal(starts("2026-12-01"), "2026-11-30T22:00:00.000Z");
  assert.equal(starts("2026-07-01"), "2026-06-30T21:00:00.000Z");
  // Clocks go forward on 29 March 2026: that day has 23 hours.
  assert.equal(starts("2026-03-29"), "2026-03-28T22:00:00.000Z");
  assert.equal(starts("2026-03-30"), "2026-03-29T21:00:00.000Z");
  // They go back on 25 October 2026: that day has 25 hours.
  assert.equal(starts("2026-10-25"), "2026-10-24T21:00:00.000Z");
  assert.equal(starts("2026-10-26"), "2026-10-25T22:00:00.000Z");
});

test("a day whose midnight the clocks skip starts right after the gap", () => {
  // Chile moves from 00:00 to 01:00 on Sunday, 6 September 2026.
  const start = startOfDay("2026-09-06", "America/Santiago");
  assert.equal(start.toISOString(), "2026-09-06T04:00:00.000Z");
  assert.equal(localDate(start, "America/Santiago"), "2026-09-06");
  const before = new Date(start.getTime() - 1);
  assert.equal(localDate(before, "America/Santiago"), "2026-09-05");
});

test("a day whose midnight happens twice starts at the first one", () => {
  // Cuba moves from 01:00 back to 00:00 on Sunday, 1 November 2026.
  assert.equal(
    startOfDay("2026-11-01", "America/Havana").toISOString(),
    "2026-11-01T04:00:00.000Z",
  );
});

test("a time on the clock is turned into its instant", () => {
  const at = (date: string, time: string): string =>
    instantOf(date, time, kyiv).toISOString();
  assert.equal(at("2026-12-24", "18:00"), "2026-12-24T16:00:00.000Z");
  assert.equal(at("2026-07-01", "18:00"), "2026-07-01T15:00:00.000Z");
  assert.equal(at("2026-12-24", "00:30"), "2026-12-23T22:30:00.000Z");
});

test("a time the clocks skip moves on by the skipped hour", () => {
  assert.equal(
    instantOf("2026-03-29", "03:30", kyiv).toISOString(),
    "2026-03-29T01:30:00.000Z",
  );
  assert.equal(localTime("2026-03-29T01:30:00.000Z", kyiv), "2026-03-29 04:30");
});

test("a time that happens twice is the first of the two", () => {
  assert.equal(
    instantOf("2026-10-25", "03:30", kyiv).toISOString(),
    "2026-10-25T00:30:00.000Z",
  );
});

test("days are added across months and years", () => {
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
  assert.equal(addDays("2028-03-01", -1), "2028-02-29");
});

test("only a known zone name is a time zone", () => {
  assert.equal(isTimeZone(kyiv), true);
  assert.equal(isTimeZone("Europe/Atlantis"), false);
});

test("a period covers whole local days, and weeks start on Monday", () => {
  // Wednesday, 00:30 in Kyiv; in UTC it is still Tuesday.
  const at = "2026-12-01T22:30:00.000Z";
  assert.deepEqual(periodRange("today", at, kyiv), {
    since: "2026-12-01T22:00:00.000Z",
    until: "2026-12-02T22:00:00.000Z",
  });
  assert.deepEqual(periodRange("yesterday", at, kyiv), {
    since: "2026-11-30T22:00:00.000Z",
    until: "2026-12-01T22:00:00.000Z",
  });
  assert.deepEqual(periodRange("this week", at, kyiv), {
    since: "2026-11-29T22:00:00.000Z",
    until: "2026-12-06T22:00:00.000Z",
  });
  assert.deepEqual(periodRange("last week", at, kyiv), {
    since: "2026-11-22T22:00:00.000Z",
    until: "2026-11-29T22:00:00.000Z",
  });
  // On a Sunday, the week is the one that is ending.
  assert.equal(
    periodRange("this week", "2026-12-06T10:00:00.000Z", kyiv).since,
    "2026-11-29T22:00:00.000Z",
  );
});

test("a period is found in English and Ukrainian, as whole words", () => {
  assert.equal(findPeriod("summarize today"), "today");
  assert.equal(findPeriod("summarise Yesterday, please"), "yesterday");
  assert.equal(findPeriod("summarize this week"), "this week");
  assert.equal(findPeriod("summarize last week"), "last week");
  assert.equal(findPeriod("підсумуй сьогодні"), "today");
  assert.equal(findPeriod("підсумок за вчора"), "yesterday");
  assert.equal(findPeriod("підсумуй цей тиждень"), "this week");
  assert.equal(findPeriod("підсумок за минулий тиждень"), "last week");
  assert.equal(findPeriod("summarize this"), undefined);
  assert.equal(findPeriod("підсумуй позавчора"), undefined);
});
