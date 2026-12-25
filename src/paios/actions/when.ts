import type { ObjectSchema } from "../synthesis/schema.js";
import { addDays, instantOf, localDate, localTime } from "../time-zone.js";

/**
 * From the words of a person to an instant (ADR-0009 §5). A model names the
 * parts and quotes the words it read them from; this code believes a part only
 * when the message bears it out. Whatever is missing, unclear, or already past
 * leads to a question, never to a guess.
 */

const weekdays = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;
type Weekday = (typeof weekdays)[number];

const nearDays = ["today", "tomorrow", "day after tomorrow"] as const;
type NearDay = (typeof nearDays)[number];

const units = ["minutes", "hours", "days", "weeks"] as const;
type Unit = (typeof units)[number];

/** The fields a schema needs for a time; the model fills in what was said. */
export const whenFields = {
  day: { type: "string", enum: [...nearDays, ...weekdays] },
  date: { type: "string" },
  time: { type: "string" },
  in_amount: { type: "string" },
  in_unit: { type: "string", enum: units },
  day_words: { type: "string" },
  time_words: { type: "string" },
} as const satisfies ObjectSchema["properties"];

export type WhenParts = Partial<Record<keyof typeof whenFields, string>>;

/** Tells a model how to fill in `whenFields`. */
export const whenInstructions: readonly string[] = [
  "- day: the day, when the message names it by a word such as tomorrow or Friday.",
  "- date: the day as MM-DD, or as YYYY-MM-DD when the message names the year.",
  "- time: the time of day as HH:MM on a 24-hour clock.",
  "- in_amount and in_unit: a distance from now, such as 20 and minutes for \"in 20 minutes\".",
  "- day_words: the exact words of the message that name the day.",
  "- time_words: the exact words of the message that name the time or the distance from now.",
  "Leave out every field that the message does not name. Never guess a day or a time.",
];

export interface WhenContext {
  message: string;
  /** The words of the message that say what is to be done, not when. */
  subject: string;
  /** Days and distances are counted from here. */
  sentAt: string;
  /** Later than `sentAt` when the message had to wait. */
  now: Date;
  timeZone: string;
  /** Asks for the day when none is named, instead of taking today. */
  needsDay?: boolean;
}

export type When = { at: Date } | { question: string };

const askTime: When = {
  question:
    "At what time? I found no clear time in the message. Please ask again with one, such as 18:00.",
};
const askDay: When = {
  question:
    "On which day? I found no clear day in the message. Please ask again with one, such as 2027-01-31 at 18:00.",
};
const askDayAndTime: When = {
  question:
    "On which day and at what time? I found neither in the message. Please ask again with both, such as 2027-01-31 at 18:00.",
};
const cannotRepeat: When = {
  question:
    "I cannot repeat something every day or week yet. Please ask for one day and time.",
};

/** Whole words only; the text is normalized before. */
export const word = (source: string): RegExp =>
  new RegExp(`(?<!\\p{L})(?:${source})(?!\\p{L})`, "gu");

const nearDayWords: Record<NearDay, RegExp> = {
  today: word("today|tonight|this (?:morning|afternoon|evening)|сьогодні"),
  tomorrow: word("(?<!after )tomorrow|завтра"),
  "day after tomorrow": word("day after tomorrow|післязавтра"),
};
const weekdayWords: Record<Weekday, RegExp> = {
  monday: word("monday|mon|понеділ(?:ок|ка|ку)"),
  tuesday: word("tuesday|tue|вівтор(?:ок|ка|ку)"),
  wednesday: word("wednesday|wed|серед[ауи]"),
  thursday: word("thursday|thu|четвер(?:га|гу)?"),
  friday: word("friday|fri|п'?ятниц[яюіі]"),
  saturday: word("saturday|sat|субот[ауи]"),
  sunday: word("sunday|sun|неділ[яюі]"),
};
const nextWords = word("next|наступн\\p{L}*");
const repeatWords = word(
  "every|each|daily|weekly|monthly|кожн\\p{L}*|що(?:дня|день|тиж|міс|ран|веч|год|рок|понед|вівт|серед|четв|п'?ят|субот|неділ)\\p{L}*",
);
const vagueWords = word(
  "half|quarter|couple|few|several|пів|півтор\\p{L}*|полов\\p{L}*|чверт\\p{L}*|кільк\\p{L}*|декільк\\p{L}*|пар[ау]",
);

const morningMarks = "a\\.?m\\.?|morning|ранку|вранці|уранці|зранку";
const eveningMarks =
  "p\\.?m\\.?|afternoon|evening|tonight|дня|вдень|удень|вечора|ввечері|увечері";
const nightMarks = "night|ночі|вночі|уночі";
/** The words that tell which half of the day an hour belongs to. */
export const timeMarks = `${morningMarks}|${eveningMarks}|${nightMarks}`;
const morningWords = word(morningMarks);
const eveningWords = word(eveningMarks);
const nightWords = word(nightMarks);
const noonWords = word("noon|midday|опівдні|полудень");
const midnightWords = word("midnight|опівночі");

export const monthNames = [
  "january|jan|січ(?:ень|н\\p{L}*)",
  "february|feb|лют(?:ий|ого|ому)",
  "march|mar|берез(?:ень|н\\p{L}*)",
  "april|apr|квіт(?:ень|н\\p{L}*)",
  "may|трав(?:ень|н\\p{L}*)",
  "june|jun|черв(?:ень|н\\p{L}*)",
  "july|jul|лип(?:ень|н\\p{L}*)",
  "august|aug|серп(?:ень|н\\p{L}*)",
  "september|sept|sep|верес(?:ень|н\\p{L}*)",
  "october|oct|жовт(?:ень|н\\p{L}*)",
  "november|nov|листопад\\p{L}*",
  "december|dec|груд(?:ень|н\\p{L}*)",
];

/** Words for some other day than today that do not tell which. */
const someDayWords = word(
  [
    "weeks?|weekends?|months?|years?|some ?day|sometime|another day",
    "тиж\\p{L}*|місяц\\p{L}*|рок[уи]|вихідн\\p{L}*|колись|якось|іншого дня",
    `(?:in|у|в) (?:${monthNames.join("|")})`,
  ].join("|"),
);
const otherYearWords = word("next year|наступн\\p{L}* ро\\p{L}*");
/** A day of the month, such as "the 28th", with or without the month. */
const ordinalDays = /(?<!\d)(\d{1,2})(?:st|nd|rd|th|-?го)(?!\p{L})/gu;

export const numberWords = new Map<string, number>([
  ...["a", "an", "one", "одну", "один"].map((name) => [name, 1] as const),
  ...["two", "два", "дві"].map((name) => [name, 2] as const),
  ...["three", "три"].map((name) => [name, 3] as const),
  ...["four", "чотири"].map((name) => [name, 4] as const),
  ...["five", "п'ять"].map((name) => [name, 5] as const),
  ...["ten", "десять"].map((name) => [name, 10] as const),
  ...["fifteen", "п'ятнадцять"].map((name) => [name, 15] as const),
  ...["twenty", "двадцять"].map((name) => [name, 20] as const),
  ...["thirty", "тридцять"].map((name) => [name, 30] as const),
]);
const unitWords: Record<Unit, string> = {
  minutes: "minutes?|mins?|хвилин\\p{L}*|хв",
  hours: "hours?|годин\\p{L}*|год",
  days: "days?|день|дні|днів|дня|добу",
  weeks: "weeks?|тиждень|тижні|тижнів",
};

/** Case, spaces, and the kinds of apostrophe make no difference. */
export function normalizeWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’‘ʼ`]/gu, "'")
    .replace(/\s+/gu, " ")
    .trim();
}

/** The part of the message the model means, as the person spelled it. */
export function quote(message: string, words: string | undefined): string | undefined {
  const spoken = message.replace(/\s+/gu, " ").trim();
  const start = normalizeWords(spoken).indexOf(normalizeWords(words ?? ""));
  const length = normalizeWords(words ?? "").length;
  return start < 0 || length === 0
    ? undefined
    : spoken.slice(start, start + length);
}

/** The words and times of a text. */
export function tokens(text: string): string[] {
  return normalizeWords(text).match(/[\p{L}\p{N}:'-]+/gu) ?? [];
}

/** The same word or time, or a longer word that differs in its ending only. */
export function isSameWord(one: string, other: string): boolean {
  const shorter = Math.min(one.length, other.length);
  return (
    one === other ||
    (shorter >= 5 &&
      !/\d/u.test(one + other) &&
      Math.abs(one.length - other.length) <= 2 &&
      one.slice(0, shorter - 1) === other.slice(0, shorter - 1))
  );
}

function has(text: string, pattern: RegExp): boolean {
  return text.search(pattern) >= 0;
}

interface Day {
  year?: number;
  month: number;
  day: number;
}

interface Distance {
  amount: number;
  unit: Unit;
}

function datesIn(text: string): Day[] {
  const found: Day[] = [];
  const add = (day?: string, month?: string | number, year?: string): void => {
    const date = { day: Number(day), month: Number(month) };
    if (date.month < 1 || date.month > 12 || date.day < 1 || date.day > 31) {
      return;
    }
    found.push({
      ...date,
      ...(year === undefined
        ? {}
        : { year: Number(year) + (year.length === 2 ? 2_000 : 0) }),
    });
  };
  monthNames.forEach((name, index) => {
    const after = `(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (?:${name})\\.?(?!\\p{L})(?:,? (\\d{4})(?!\\d))?`;
    for (const match of text.matchAll(new RegExp(`(?<!\\d)${after}`, "gu"))) {
      add(match[1], index + 1, match[2]);
    }
    const before = `(?:${name})\\.? (\\d{1,2})(?:st|nd|rd|th)?(?![\\d:])(?:,? (\\d{4})(?!\\d))?`;
    for (const match of text.matchAll(new RegExp(`(?<!\\p{L}|\\d )${before}`, "gu"))) {
      add(match[1], index + 1, match[2]);
    }
  });
  for (const match of text.matchAll(/(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/gu)) {
    add(match[3], match[2], match[1]);
  }
  for (const match of text.matchAll(
    /(?<![\d.])(\d{1,2})\.(\d{1,2})(?:\.(\d{4}|\d{2}))?(?!\d)/gu,
  )) {
    add(match[1], match[2], match[3]);
  }
  // Written day first or month first, depending on the country.
  for (const match of text.matchAll(
    /(?<![\d/])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?!\d)/gu,
  )) {
    add(match[1], match[2], match[3]);
    if (match[1] !== match[2]) {
      add(match[2], match[1], match[3]);
    }
  }
  return found;
}

export function distancesIn(text: string): Distance[] {
  const amounts = [...numberWords.keys()].join("|");
  return units.flatMap((unit) =>
    [
      ...text.matchAll(
        word(`(?:in|через) (?:(\\d{1,4}|${amounts}) ?)?(?:${unitWords[unit]})`),
      ),
    ].map(([, amount = "a"]) => ({
      amount: numberWords.get(amount) ?? Number(amount),
      unit,
    })),
  );
}

/** Every time of day that the words can mean, as `HH:MM`. */
export function clockTimesIn(words: string, message: string): Set<string> {
  const times = new Set<string>();
  if (has(words, vagueWords)) {
    return times;
  }
  if (has(words, noonWords)) {
    times.add("12:00");
  }
  if (has(words, midnightWords)) {
    times.add("00:00");
  }
  const marks = [morningWords, eveningWords, nightWords];
  // "8" may stand apart from the "tonight" that explains it.
  const marked = marks.some((mark) => has(words, mark)) ? words : message;
  const [morning, evening, night] = marks.map((mark) => has(marked, mark));
  for (const [, first, minute = "00"] of words.matchAll(
    /(?<![\d:.])(\d{1,2})(?:[:.](\d{2}))?(?!\d)/gu,
  )) {
    let hour = Number(first);
    if (hour > 23 || Number(minute) > 59) {
      continue;
    }
    if (hour >= 1 && hour <= 12) {
      if (morning === true && evening === true) {
        continue;
      }
      if (morning === true) {
        hour %= 12;
      } else if (evening === true) {
        hour = (hour % 12) + 12;
      } else if (night === true) {
        hour = hour >= 6 ? (hour + 12) % 24 : hour;
      }
    }
    times.add(`${String(hour).padStart(2, "0")}:${minute}`);
  }
  return times;
}

/** Without the claimed time, as "10.12" could be read as a date too. */
function withoutTime(text: string, time: string | undefined): string {
  const [hour, minute] = (time ?? "").split(":");
  if (hour === undefined || minute === undefined || !/^\d{2}$/u.test(minute)) {
    return text;
  }
  const hours = `0?${String(Number(hour))}|0?${String(Number(hour) % 12)}`;
  return text.replace(new RegExp(`(?<![\\d.])(?:${hours})\\.${minute}(?![\\d.])`, "u"), " ");
}

function weekdayOf(date: string): Weekday | undefined {
  // `getUTCDay` counts from Sunday.
  return weekdays[(new Date(date).getUTCDay() + 6) % 7];
}

/** The day itself; without a year, the next one from today on. */
function dateOf({ year, month, day }: Day, today: string): string | undefined {
  const of = (inYear: number): string =>
    [inYear, month, day]
      .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, "0"))
      .join("-");
  const thisYear = Number(today.slice(0, 4));
  const date =
    year !== undefined
      ? of(year)
      : of(thisYear) >= today
        ? of(thisYear)
        : of(thisYear + 1);
  const instant = Date.parse(date);
  return !Number.isNaN(instant) &&
    new Date(instant).toISOString().slice(0, 10) === date
    ? date
    : undefined;
}

/** The one day that the words name and the model read, or nothing. */
function findDay(
  text: string,
  parts: WhenParts,
  distances: Distance[],
  { today, needsDay }: { today: string; needsDay: boolean },
): string | undefined {
  const near = nearDays.filter((day) => has(text, nearDayWords[day]));
  const named = weekdays.filter((day) => has(text, weekdayWords[day]));
  const dates = datesIn(withoutTime(text, parts.time));
  const far = distances.filter(({ unit }) => unit === "days" || unit === "weeks");
  const ordinals = [...text.matchAll(ordinalDays)].map(([, day]) => Number(day));
  if (near.length + named.length + dates.length + far.length === 0) {
    // "Today" is what a time alone means; any other day was made up.
    return !needsDay &&
      ordinals.length === 0 &&
      !has(text, someDayWords) &&
      (parts.day ?? "today") === "today" &&
      parts.date === undefined &&
      parts.in_amount === undefined
      ? today
      : undefined;
  }

  const [, month, day] = /^(?:\d{4}-)?(\d{2})-(\d{2})$/u.exec(parts.date ?? "") ?? [];
  const isRead =
    near.some((name) => name === parts.day) ||
    named.some((name) => name === parts.day) ||
    dates.some((date) => date.month === Number(month) && date.day === Number(day)) ||
    far.some(({ amount, unit }) => String(amount) === parts.in_amount && unit === parts.in_unit);
  if (!isRead || parts.day_words === undefined || named.length > 1) {
    return undefined;
  }
  if (has(text, otherYearWords) && dates.every(({ year }) => year === undefined)) {
    return undefined;
  }
  const fits = (date: string | undefined): string | undefined =>
    ordinals.every((ordinal) => ordinal === Number(date?.slice(-2)))
      ? date
      : undefined;

  const candidates = new Set<string | undefined>([
    ...near.map((name) => addDays(today, nearDays.indexOf(name))),
    ...dates.map((date) => dateOf(date, today)),
    ...far.map(({ amount, unit }) =>
      addDays(today, amount * (unit === "weeks" ? 7 : 1)),
    ),
  ]);
  const [weekday] = named;
  if (candidates.size === 0 && weekday !== undefined) {
    // On a Friday, "Friday" and "next Friday" can both mean two days.
    if (weekdayOf(today) === weekday || has(text, nextWords)) {
      return undefined;
    }
    return fits(
      [1, 2, 3, 4, 5, 6]
        .map((days) => addDays(today, days))
        .find((date) => weekdayOf(date) === weekday),
    );
  }
  const [date] = candidates;
  return candidates.size !== 1 ||
    date === undefined ||
    (weekday !== undefined && weekdayOf(date) !== weekday)
    ? undefined
    : fits(date);
}

export function resolveWhen(reading: WhenParts, context: WhenContext): When {
  const { sentAt, now, timeZone } = context;
  const message = normalizeWords(context.message);
  const parts = Object.fromEntries(
    Object.entries(reading).filter(([, value]) => value.trim() !== ""),
  ) as WhenParts;
  for (const name of ["day_words", "time_words"] as const) {
    const quoted = normalizeWords(parts[name] ?? "");
    if (quoted === "" || !message.includes(quoted)) {
      delete parts[name];
    } else {
      parts[name] = quoted;
    }
  }
  if (parts.time !== undefined) {
    parts.time = parts.time.trim().padStart(5, "0");
  }
  const { day_words, time_words } = parts;
  const subject = normalizeWords(context.subject);
  // The words of the time inside the subject mean that it was cut out badly.
  const isApart = ![day_words, time_words].some(
    (quoted) => quoted !== undefined && subject.includes(quoted),
  );
  const text = isApart && subject !== "" ? message.replace(subject, " ") : message;

  if (has(text, repeatWords)) {
    return cannotRepeat;
  }
  const distances = distancesIn(text);
  const soon = distances.filter(({ unit }) => unit === "minutes" || unit === "hours");
  let at: Date;
  if (soon.length > 0) {
    const [distance] = soon;
    const isClear =
      distance !== undefined &&
      distances.length === 1 &&
      time_words !== undefined &&
      String(distance.amount) === parts.in_amount &&
      distance.unit === parts.in_unit &&
      !has(text, vagueWords);
    if (!isClear) {
      return askTime;
    }
    const milliseconds =
      distance.amount * (distance.unit === "hours" ? 3_600_000 : 60_000);
    at = new Date(Date.parse(sentAt) + milliseconds);
  } else {
    const date = findDay(text, parts, distances, {
      today: localDate(sentAt, timeZone),
      needsDay: context.needsDay === true,
    });
    if (
      parts.time === undefined ||
      time_words === undefined ||
      !clockTimesIn(time_words, text).has(parts.time)
    ) {
      return context.needsDay === true && date === undefined
        ? askDayAndTime
        : askTime;
    }
    if (date === undefined) {
      return askDay;
    }
    at = instantOf(date, parts.time, timeZone);
  }
  if (at.getTime() <= Math.max(now.getTime(), Date.parse(sentAt))) {
    return {
      question: `${localTime(at, timeZone)} has already passed. For which day and time do you want it? Please ask again with both.`,
    };
  }
  return { at };
}
