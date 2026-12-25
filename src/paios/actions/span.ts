import type { ObjectSchema } from "../synthesis/schema.js";
import { addDays, instantOf, localTime } from "../time-zone.js";
import {
  clockTimesIn,
  distancesIn,
  monthNames,
  normalizeWords,
  numberWords,
  resolveWhen,
  timeMarks,
  whenFields,
  whenInstructions,
  word,
  type WhenContext,
  type WhenParts,
} from "./when.js";

/**
 * From the words of a person to the start and the end of an event (ADR-0009
 * §5). The start is found as for a reminder. The length is read here, from the
 * message itself: a model that overlooks it must not shorten the event.
 */

export const spanFields = {
  ...whenFields,
  length_words: { type: "string" },
} as const satisfies ObjectSchema["properties"];

export type SpanParts = WhenParts & { length_words?: string };

export const spanInstructions: readonly string[] = [
  ...whenInstructions,
  "- length_words: the exact words of the message that say how long it lasts or when it ends.",
];

export type Span = { start: Date; end: Date } | { question: string };

const defaultMinutes = 60;
const maxMinutes = 24 * 60;
/** An end before the start means the next morning, but not half a day later. */
const maxNightMs = 12 * 60 * 60 * 1_000;

const askLength: Span = {
  question:
    "How long does it last? I could not read the length. Please ask again with one of up to 24 hours, such as: for 2 hours, or: from 9:30 to 11:00.",
};

const amounts = [...numberWords.keys()].join("|");
const amount = `(\\d{1,3}(?:[.,]\\d)?|${amounts})`;
const hours = "(?:hours?|hrs?|години|годин|год)";
const minutes = "(?:minutes?|mins?|хвилин\\p{L}*|хв)";
/** What stands before a number makes it part of something else. */
const alone = "(?<![\\p{L}\\d.,:])(?<!(?<!\\p{L})(?:in|через|of|and|or|або|half|quarter|past|з|і|й|та) )";
const ends = "(?!\\p{L})(?! (?:before|after|earlier|later|and a half|до|перед|раніше|пізніше|потому))";

function phrase(source: string): RegExp {
  return new RegExp(`${alone}(?:${source})${ends}`, "gu");
}

/** Every way to say a length, the longest first; each gives its minutes. */
const lengthPhrases: [RegExp, (...found: string[]) => number][] = [
  [phrase("(?:an|one|1) hour and a half|(?:one|1) and a half hours|півтори години|годину з половиною"), () => 90],
  [phrase("half an hour|пів ?години"), () => 30],
  [
    phrase(`${amount} ?(?:${hours}|hour|годину),?(?: and| і| й| та)? (\\d{1,2}) ?${minutes}`),
    (whole = "", rest) => numberOf(whole) * 60 + Number(rest),
  ],
  [phrase("(\\d{1,2})h ?(\\d{1,2})m?"), (whole, rest) => Number(whole) * 60 + Number(rest)],
  [phrase("(\\d{1,2})h"), (whole) => Number(whole) * 60],
  [phrase("(\\d{1,3})m"), (whole) => Number(whole)],
  // "10 годину" is ten o'clock, "1 годину" is a length.
  [phrase("(?:1|одну) годину"), () => 60],
  [phrase(`${amount} ?${hours}`), (whole = "") => numberOf(whole) * 60],
  [phrase(`${amount} ?${minutes}`), (whole = "") => numberOf(whole)],
  [/(?<=(?<!\p{L})(?:на|протягом) )годину(?!\p{L})/gu, () => 60],
];

function numberOf(said: string): number {
  return numberWords.get(said) ?? Number(said.replace(",", "."));
}

const mark = `(?: ?(${timeMarks})(?!\\p{L}))?`;
const clock = `(\\d{1,2}(?:[:.]\\d{2})?)${mark}`;
const between = "(?: ?[-–—] ?|,? (?:to|till|until|до|по) )";
const months = `(?:${monthNames.join("|")})`;
const month = `(?! ${months}(?!\\p{L}))`;
/** "9:30-10:30", "from 2 to 3 pm", "at 9:30 until 11"; not a date such as 2027-01-12. */
const rangePhrase = new RegExp(
  `(?<![\\p{L}\\d.:/-])${clock}${between}${clock}${month}(?![\\d/:-])`,
  "gu",
);
/** An end that stands apart from its start. */
const endPhrase = new RegExp(
  `(?<!\\p{L})(?:until|till|до) ${clock}${month}(?![\\d/:.-])`,
  "gu",
);

/** Words about a length that nothing above could read. */
const unreadLength = [
  word("hours?|hrs?|minutes?|mins?|години|годин|хвилин\\p{L}*|хв"),
  word("until|till|до (?:\\d|опівдня|полудня|обіду|вечора|ранку|кінця|ночі)\\p{L}*"),
  word("all[- ]day|(?:the )?whole day|(?:весь|цілий|увесь) день"),
  // An event over several days, such as "9-10 January".
  word(`\\d{1,2}${between}\\d{1,2} ${months}|${months} \\d{1,2}${between}\\d{1,2}`),
  word(`(?:for|на|протягом) (?:\\d+|${amounts}) (?:days?|weeks?|months?|дні|днів|тиждень|тижні|тижнів)`),
];

/** Minutes from the start of a half of the day. */
function onHalfDay(time: string): number {
  const [hour, minute = "0"] = time.split(/[:.]/u);
  return (Number(hour) % 12) * 60 + Number(minute);
}

interface Said {
  /** What is left of the text when the length is taken out. */
  text: string;
  /** Every length found, in minutes. */
  minutes: number[];
  /** The words of every end found. */
  ends: string[];
}

function takeLength(given: string): Said {
  const minutes: number[] = [];
  const ends: string[] = [];
  let text = given.replace(
    rangePhrase,
    (_, start: string, startMark: string | undefined, end: string, endMark: string | undefined) => {
      ends.push(`${end} ${endMark ?? ""}`.trim());
      // In "from 2 to 3 pm" the start is in the afternoon too; in "from 11 to 1 pm" not.
      const shared = onHalfDay(start) < onHalfDay(end) ? endMark : undefined;
      return `${start} ${startMark ?? shared ?? ""}`.trim();
    },
  );
  text = text.replace(endPhrase, (_, end: string, endMark: string | undefined) => {
    ends.push(`${end} ${endMark ?? ""}`.trim());
    return " ";
  });
  for (const [pattern, minutesOf] of lengthPhrases) {
    text = text.replace(pattern, (_, ...found: unknown[]) => {
      minutes.push(minutesOf(...found.filter((part) => typeof part === "string")));
      return " ";
    });
  }
  return { text: normalizeWords(text), minutes, ends };
}

/** Whether words about a length are left that were not understood. */
function isUnread(text: string): boolean {
  const rest = distancesIn(text).length > 0 ? text.replace(distance, " ") : text;
  return unreadLength.some((pattern) => rest.search(pattern) >= 0);
}
const distance = new RegExp(
  `(?<!\\p{L})(?:in|через) (?:(?:\\d{1,4}|${amounts}) ?)?(?:\\p{L}+)`,
  "gu",
);

export function resolveSpan(
  { length_words, ...parts }: SpanParts,
  context: Omit<WhenContext, "needsDay">,
): Span {
  const message = normalizeWords(context.message);
  const subject = normalizeWords(context.subject);
  const quotes = [parts.day_words, parts.time_words].map((words) =>
    normalizeWords(words ?? ""),
  );
  // A title that holds the time was cut out badly; nothing is taken out then.
  const isApart = !quotes.some((words) => words !== "" && subject.includes(words));
  const withoutSubject = (text: string): string =>
    isApart && subject !== "" ? text.replace(subject, " ") : text;

  const said = takeLength(normalizeWords(withoutSubject(message)));
  const inSubject = takeLength(subject);
  const clean = (words: string | undefined): string =>
    takeLength(normalizeWords(withoutSubject(normalizeWords(words ?? "")))).text;

  const when = resolveWhen(
    {
      ...parts,
      day_words: clean(parts.day_words),
      time_words: clean(parts.time_words),
    },
    { ...context, message: said.text, subject: "", needsDay: true },
  );
  if ("question" in when) {
    return when;
  }

  const claimed = normalizeWords(length_words ?? "");
  const isFound = said.minutes.length + said.ends.length > 0;
  const isOverlooked =
    !isFound &&
    claimed !== "" &&
    message.includes(claimed) &&
    !quotes.some((words) => words.includes(claimed));
  if (
    said.minutes.length + said.ends.length > 1 ||
    inSubject.minutes.length + inSubject.ends.length > 0 ||
    isOverlooked ||
    isUnread(said.text)
  ) {
    return askLength;
  }

  const start = when.at;
  const [endWords] = said.ends;
  if (endWords === undefined) {
    const [length = defaultMinutes] = said.minutes;
    return Number.isInteger(length) && length > 0 && length <= maxMinutes
      ? { start, end: new Date(start.getTime() + length * 60_000) }
      : askLength;
  }
  const [time, ...others] = clockTimesIn(endWords, said.text);
  if (time === undefined || others.length > 0) {
    return askLength;
  }
  const date = localTime(start, context.timeZone).slice(0, 10);
  const sameDay = instantOf(date, time, context.timeZone);
  if (sameDay > start) {
    return { start, end: sameDay };
  }
  const nextDay = instantOf(addDays(date, 1), time, context.timeZone);
  return nextDay.getTime() - start.getTime() <= maxNightMs
    ? { start, end: nextDay }
    : askLength;
}
