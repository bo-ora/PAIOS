/**
 * Calendar days in a time zone (ADR-0009 §7). Times are stored in UTC; a day
 * such as "today" is the family's day. Dates are `YYYY-MM-DD`.
 */

const dayInMs = 86_400_000;

const formats = new Map<string, Intl.DateTimeFormat>();

function formatFor(timeZone: string): Intl.DateTimeFormat {
  let format = formats.get(timeZone);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      calendar: "gregory",
      numberingSystem: "latn",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formats.set(timeZone, format);
  }
  return format;
}

/** What the clock on the wall shows, as if it were UTC. */
function wallTime(instant: number, timeZone: string): number {
  const parts = new Map(
    formatFor(timeZone)
      .formatToParts(instant)
      .map((part) => [part.type, Number(part.value)]),
  );
  const read = (type: Intl.DateTimeFormatPartTypes): number =>
    parts.get(type) ?? 0;
  return Date.UTC(
    read("year"),
    read("month") - 1,
    read("day"),
    read("hour"),
    read("minute"),
    read("second"),
  );
}

export function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function isTimeZone(name: string): boolean {
  try {
    formatFor(name);
    return true;
  } catch {
    return false;
  }
}

/** The calendar day of an instant in the zone. */
export function localDate(instant: string | Date, timeZone: string): string {
  const wall = wallTime(new Date(instant).getTime(), timeZone);
  return new Date(wall).toISOString().slice(0, 10);
}

/** The date and time on the clock of the zone, `YYYY-MM-DD HH:MM`. */
export function localTime(instant: string | Date, timeZone: string): string {
  const wall = wallTime(new Date(instant).getTime(), timeZone);
  return new Date(wall).toISOString().slice(0, 16).replace("T", " ");
}

/** A date with the name of its day, as a model reads it best. */
export function dayName(date: string): string {
  const weekday = new Date(date).toLocaleDateString("en-US", {
    weekday: "long",
    timeZone: "UTC",
  });
  return `${date}, ${weekday}`;
}

/** Whether it is a day of the calendar, written `YYYY-MM-DD`. */
export function isDate(written: string): boolean {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(written) ? new Date(written) : undefined;
  return (
    day !== undefined &&
    !Number.isNaN(day.getTime()) &&
    day.toISOString().startsWith(written)
  );
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(date) + days * dayInMs).toISOString().slice(0, 10);
}

/**
 * The instant at which the clock of the zone shows `time` (`HH:MM`). A time that
 * the clocks skip moves on by the skipped hour; one that happens twice is the
 * first of the two.
 */
export function instantOf(date: string, time: string, timeZone: string): Date {
  const wall = Date.parse(`${date}T${time}Z`);
  // The offsets a day earlier and later are those on both sides of a change.
  const [before = wall, after = wall] = [-dayInMs, dayInMs].map((shift) => {
    const near = wall + shift;
    return wall - (wallTime(near, timeZone) - near);
  });
  const exact = [before, after].filter(
    (instant) => wallTime(instant, timeZone) === wall,
  );
  return new Date(exact.length === 0 ? before : Math.min(...exact));
}

/**
 * The first instant of a local day. When the clocks skip midnight, the day
 * starts right after the gap; when midnight happens twice, at the first one.
 */
export function startOfDay(date: string, timeZone: string): Date {
  return instantOf(date, "00:00", timeZone);
}
