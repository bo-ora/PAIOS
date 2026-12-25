import type { DatabaseSync } from "node:sqlite";

import { openKnowledgeDatabase } from "../knowledge/database.js";
import { addDays, instantOf, localDate } from "../time-zone.js";

/**
 * When the morning brief comes, and what the last one covered (ADR-0009 §7).
 * It is on the disk, so a restart neither forgets nor repeats a brief.
 */

/** Until the owner chooses another time. */
const defaultTime = "07:30";

export interface BriefState {
  /** `HH:MM` on the clock of the family. */
  time: string;
  /** The local day of the last brief; absent before the first start. */
  lastDate: string | undefined;
  /** Briefs have told about the email that came before this. */
  emailUntil: string | undefined;
}

export interface BriefSchedule {
  read(): BriefState;
  setTime(time: string): void;
  /** Marks a day as done; `emailUntil` stays when the email was not read. */
  settle(date: string, emailUntil?: string): void;
}

interface Row {
  time: string | null;
  lastDate: string | null;
  emailUntil: string | null;
}

export function createBriefSchedule(dataRoot: string): BriefSchedule {
  function withDatabase<T>(use: (database: DatabaseSync) => T): T {
    const connection = openKnowledgeDatabase(dataRoot);
    try {
      return use(connection.database);
    } finally {
      connection.close();
    }
  }

  return {
    read() {
      const row = withDatabase(
        (database) =>
          database
            .prepare(`
              SELECT time, last_date AS lastDate, email_until AS emailUntil
              FROM brief_schedule
            `)
            .get() as Row | undefined,
      );
      return {
        time: row?.time ?? defaultTime,
        lastDate: row?.lastDate ?? undefined,
        emailUntil: row?.emailUntil ?? undefined,
      };
    },

    setTime(time) {
      withDatabase((database) =>
        database
          .prepare(`
            INSERT INTO brief_schedule (id, time) VALUES (1, ?)
            ON CONFLICT (id) DO UPDATE SET time = excluded.time
          `)
          .run(time),
      );
    },

    settle(date, emailUntil) {
      withDatabase((database) =>
        database
          .prepare(`
            INSERT INTO brief_schedule (id, last_date, email_until)
            VALUES (1, ?, ?)
            ON CONFLICT (id) DO UPDATE SET
              last_date = excluded.last_date,
              email_until = coalesce(excluded.email_until, email_until)
          `)
          .run(date, emailUntil ?? null),
      );
    },
  };
}

/**
 * The day whose brief comes next, and whether it is due by now. A day that went
 * by without a brief is not made up for; the day itself is, however late.
 */
export function nextBrief(
  { time, lastDate }: BriefState,
  now: Date,
  timeZone: string,
): { date: string; isDue: boolean } {
  const today = localDate(now, timeZone);
  const isTimePast = now >= instantOf(today, time, timeZone);
  // Before the first start there was no brief to miss.
  const isDone = lastDate === undefined ? isTimePast : lastDate >= today;
  return isDone
    ? { date: addDays(today, 1), isDue: false }
    : { date: today, isDue: isTimePast };
}
