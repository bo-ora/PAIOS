import type { CalendarEntry, CalendarProvider } from "../actions/calendar-provider.js";
import {
  emailLines,
  emailNotConnected,
  emailPeriodMilliseconds,
} from "../actions/email.js";
import type { EmailProvider } from "../actions/email-provider.js";
import { plainLine } from "../actions/web-links.js";
import { ConnectorError } from "../connector-error.js";
import { ownWordTypes, type ScopedMemory } from "../knowledge/chat-memory.js";
import { isStorageFailure } from "../knowledge/storage-failure.js";
import { Grant } from "../people/people.js";
import type { ReminderStore } from "../scheduler/reminders.js";
import type { AnswerSynthesisProvider } from "../synthesis/provider.js";
import type { Workspace } from "../telegram/messaging.js";
import { RequestNotReadError } from "../telegram/requests.js";
import { failureReason, withRetry, type RetryOptions } from "../telegram/retry.js";
import { addDays, localDate, localTime, startOfDay } from "../time-zone.js";
import { findPlans } from "./plans.js";

/**
 * What the morning brief says. Each section is worked out by itself: one that
 * fails says so and leaves the others as they are.
 */

const maxEvents = 20;
const maxLineLength = 200;
/** Older notes are not searched for plans. */
const notePeriodDays = 7;

export interface BriefSources {
  /** The owner's private chat: what the owner wrote there, and its reminders. */
  chat: ScopedMemory;
  workspace: Workspace;
  reminders: Pick<ReminderStore, "scheduled">;
  /** Those of the messages that somebody else wrote and the owner passed on. */
  forwarded: (recordIds: readonly string[]) => ReadonlySet<string>;
  /** The model that serves this chat. */
  synthesis: Pick<AnswerSynthesisProvider, "structure">;
  /** Absent until the owner has signed in. */
  calendar?: CalendarProvider;
  email?: EmailProvider;
  timeZone: string;
  retry: RetryOptions;
}

/** Proof that whoever gets the brief may see what is in it. */
export interface BriefGrants {
  ask: Grant<"ask">;
  calendar: Grant<"calendar">;
  email: Grant<"email">;
  reminders: Grant<"reminders">;
}

export interface BriefMoment {
  /** The local day the brief is about. */
  date: string;
  now: Date;
  /** Up to when the last brief told about email. */
  emailUntil?: string;
}

export interface Brief {
  text: string;
  isEmailRead: boolean;
  /** For the log: what failed, and why, without any content. */
  failures: { section: "calendar" | "email" | "plans"; reason: string }[];
}

interface Section {
  lines: string[];
  failure?: string;
}

function failed(what: string, error: unknown): Section {
  // Without the store there is no brief at all, and it is tried again.
  if (isStorageFailure(error)) {
    throw error;
  }
  const cause = error instanceof RequestNotReadError ? error.cause : undefined;
  return {
    lines: [
      `${what} could not be read${error instanceof ConnectorError ? `: ${error.message}` : "."}`,
    ],
    failure: failureReason(cause ?? error),
  };
}

function eventLine({ title, time }: CalendarEntry, date: string, timeZone: string): string {
  const name = plainLine(title, maxLineLength) || "(no title)";
  if (time === undefined) {
    return `• All day: ${name}`;
  }
  const [start, end] = [time.start, time.end].map((instant) => {
    const local = localTime(instant, timeZone);
    return local.startsWith(date) ? local.slice(11) : local;
  });
  return `• ${start}–${end} ${name}`;
}

async function calendarSection(
  { calendar, timeZone, retry }: BriefSources,
  { date }: BriefMoment,
): Promise<Section> {
  if (calendar === undefined) {
    return {
      lines: [
        "No calendar is connected. The owner can connect one with ./paios assistant google-login.",
      ],
    };
  }
  try {
    const events = await withRetry(() => calendar.on(date, timeZone), retry);
    if (events.length === 0) {
      return { lines: ["No events today."] };
    }
    const rest = events.length - maxEvents;
    return {
      lines: [
        ...events
          .slice(0, maxEvents)
          .map((event) => eventLine(event, date, timeZone)),
        ...(rest > 0 ? [`…and ${rest} more.`] : []),
      ],
    };
  } catch (error) {
    return failed("The calendar", error);
  }
}

async function emailSection(
  { email, retry }: BriefSources,
  { now, emailUntil }: BriefMoment,
): Promise<Section> {
  if (email === undefined) {
    return { lines: [emailNotConnected] };
  }
  const since = new Date(
    emailUntil ?? now.getTime() - emailPeriodMilliseconds,
  );
  try {
    const unread = await withRetry(() => email.unreadSince(since), retry);
    return {
      lines: unread.total === 0 ? ["No new email."] : emailLines(unread),
    };
  } catch (error) {
    return failed("Email", error);
  }
}

async function plansSection(
  { person }: BriefGrants["ask"],
  { chat, workspace, reminders, forwarded, synthesis, timeZone }: BriefSources,
  { date, now }: BriefMoment,
): Promise<Section> {
  const due = reminders
    .scheduled(workspace)
    .filter(({ dueAt }) => localDate(dueAt, timeZone) === date)
    .map(
      ({ dueAt, text }) =>
        `• ${localTime(dueAt, timeZone).slice(11)} ${plainLine(text, maxLineLength)} (reminder)`,
    );
  try {
    const written = chat.memory
      .between(
        chat.scope,
        {
          since: startOfDay(addDays(date, -notePeriodDays), timeZone).toISOString(),
          until: now.toISOString(),
        },
        [...ownWordTypes],
      )
      .filter(
        ({ message }) =>
          message?.origin === "live" && message.authorId === person.id,
      );
    const passedOn = forwarded(written.map(({ id }) => id));
    const notes = written.filter(({ id }) => !passedOn.has(id));
    const plans = (await findPlans(notes, date, { synthesis, timeZone }))
      .map((plan) => plainLine(plan, maxLineLength))
      .filter((plan) => plan !== "")
      .map((plan) => `• ${plan}`);
    const lines = [...plans, ...due];
    return {
      lines:
        lines.length === 0
          ? ["No plans in your recent notes, and no reminders today."]
          : lines,
    };
  } catch (error) {
    const { lines, ...rest } = failed("Your notes", error);
    return { ...rest, lines: [...due, ...lines] };
  }
}

export async function composeBrief(
  grants: BriefGrants,
  sources: BriefSources,
  moment: BriefMoment,
): Promise<Brief> {
  Grant.require(grants.ask, "ask");
  Grant.require(grants.calendar, "calendar");
  Grant.require(grants.email, "email");
  Grant.require(grants.reminders, "reminders");
  const [calendar, email, plans] = await Promise.all([
    calendarSection(sources, moment),
    emailSection(sources, moment),
    plansSection(grants.ask, sources, moment),
  ]);
  const failures = Object.entries({ calendar, email, plans }).flatMap(
    ([section, { failure }]) =>
      failure === undefined
        ? []
        : [{ section: section as "calendar" | "email" | "plans", reason: failure }],
  );
  return {
    text: [
      `☀️ Morning brief, ${moment.date}`,
      ["📅 Calendar", ...calendar.lines].join("\n"),
      ["✉️ Email", ...email.lines].join("\n"),
      ["📝 Plans", ...plans.lines].join("\n"),
    ].join("\n\n"),
    isEmailRead: sources.email !== undefined && email.failure === undefined,
    failures,
  };
}
