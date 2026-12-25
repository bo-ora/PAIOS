import type { TimeRange } from "../knowledge/chat-memory.js";
import { addDays, localDate, startOfDay } from "../time-zone.js";

/** The stretches of time a person can ask a summary of. */
export const periods = ["today", "yesterday", "this week", "last week"] as const;

export type Period = (typeof periods)[number];

// `\b` knows only Latin letters, so the word borders are spelled out.
const wordings: [Period, RegExp][] = [
  ["today", /(?<!\p{L})(today|сьогодні)(?!\p{L})/iu],
  ["yesterday", /(?<!\p{L})(yesterday|вчора|учора)(?!\p{L})/iu],
  ["this week", /(?<!\p{L})(this week|(цей|цього) тиж(день|ня))(?!\p{L})/iu],
  ["last week", /(?<!\p{L})(last week|минул(ий|ого) тиж(день|ня))(?!\p{L})/iu],
];

export function findPeriod(text: string): Period | undefined {
  return wordings.find(([, wording]) => wording.test(text))?.[0];
}

/** The period around the moment `at`, in whole local days; weeks start on Monday. */
export function periodRange(
  period: Period,
  at: string,
  timeZone: string,
): TimeRange {
  const today = localDate(at, timeZone);
  const monday = addDays(today, -((new Date(today).getUTCDay() + 6) % 7));
  const [first, days] = {
    today: [today, 1] as const,
    yesterday: [addDays(today, -1), 1] as const,
    "this week": [monday, 7] as const,
    "last week": [addDays(monday, -7), 7] as const,
  }[period];
  return {
    since: startOfDay(first, timeZone).toISOString(),
    until: startOfDay(addDays(first, days), timeZone).toISOString(),
  };
}
