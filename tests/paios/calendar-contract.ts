import * as assert from "node:assert/strict";

import type {
  CalendarEntry,
  CalendarEvent,
  CalendarProvider,
} from "../../src/paios/actions/calendar-provider.js";
import { ConnectorError } from "../../src/paios/connector-error.js";
import { localDate } from "../../src/paios/time-zone.js";

/** An event without a time, from its first day to its last. */
export interface DayEvent {
  title: string;
  first: string;
  last: string;
}

/** A calendar in memory. */
export class FakeCalendar implements CalendarProvider {
  /** What is in the calendar; null stands for an event that was deleted. */
  readonly held = new Map<string, CalendarEvent | null>();
  readonly dayEvents: DayEvent[] = [];
  isReachable = true;
  /** Failures of the next calls; the event is created when told so. */
  readonly failures: { error: Error; created?: true }[] = [];
  calls = 0;

  async on(date: string, timeZone: string): Promise<CalendarEntry[]> {
    this.calls += 1;
    await Promise.resolve();
    if (!this.isReachable) {
      throw new ConnectorError("The calendar cannot be reached.", { retryable: true });
    }
    const failure = this.failures.shift();
    if (failure !== undefined) {
      throw failure.error;
    }
    const lastDay = ({ end }: CalendarEvent): string =>
      localDate(new Date(Date.parse(end) - 1), timeZone);
    return [
      ...this.dayEvents
        .filter(({ first, last }) => first <= date && date <= last)
        .map(({ title }) => ({ title })),
      ...[...this.held.values()]
        .filter((event) => event !== null)
        .filter((event) => localDate(event.start, timeZone) <= date && date <= lastDay(event))
        .sort((one, other) => one.start.localeCompare(other.start))
        .map(({ title, start, end }) => ({ title, time: { start, end } })),
    ];
  }

  async create(event: CalendarEvent): Promise<CalendarEvent> {
    this.calls += 1;
    await Promise.resolve();
    if (!this.isReachable) {
      throw new ConnectorError("The calendar cannot be reached.", { retryable: true });
    }
    const failure = this.failures.shift();
    if (failure !== undefined && failure.created !== true) {
      throw failure.error;
    }
    const held = this.held.get(event.id);
    if (held === null) {
      throw new ConnectorError("The event was deleted.", { retryable: false });
    }
    this.held.set(event.id, held ?? event);
    if (failure !== undefined) {
      throw failure.error;
    }
    return held ?? event;
  }
}

/** A calendar under test, and a look at it past the provider. */
export interface CalendarBench {
  calendar: CalendarProvider;
  events: () => CalendarEvent[];
  /** A person puts an event without a time into their calendar. */
  addDayEvent: (event: DayEvent) => void;
  disconnect: () => void;
  /** A person deletes the event in their calendar. */
  remove: (id: string) => void;
}

const dentist: CalendarEvent = {
  id: "0a1b2c3d4e5f",
  title: "Dentist",
  start: "2027-01-12T07:30:00.000Z",
  end: "2027-01-12T08:30:00.000Z",
  timeZone: "Europe/Kyiv",
};

/** What every calendar must do. */
export const calendarContract: {
  claim: string;
  check: (bench: CalendarBench) => Promise<void>;
}[] = [
  {
    claim: "creates an event as it was given and returns it",
    check: async ({ calendar, events }) => {
      assert.deepEqual(await calendar.create(dentist), dentist);
      assert.deepEqual(events(), [dentist]);
    },
  },
  {
    claim: "creates one event per id and returns the one it holds",
    check: async ({ calendar, events }) => {
      await calendar.create(dentist);
      assert.deepEqual(await calendar.create({ ...dentist, title: "Another" }), dentist);
      assert.deepEqual(events(), [dentist]);
      await calendar.create({ ...dentist, id: "ffffff" });
      assert.equal(events().length, 2);
    },
  },
  {
    claim: "does not bring back an event that was deleted",
    check: async ({ calendar, events, remove }) => {
      await calendar.create(dentist);
      remove(dentist.id);
      await assert.rejects(
        calendar.create(dentist),
        (error) => error instanceof ConnectorError && !error.retryable && !error.mayHaveHappened,
      );
      assert.deepEqual(events(), []);
    },
  },
  {
    claim: "tells that nothing was created when it cannot be reached",
    check: async ({ calendar, events, disconnect }) => {
      disconnect();
      await assert.rejects(
        calendar.create(dentist),
        (error) => error instanceof ConnectorError && error.retryable && !error.mayHaveHappened,
      );
      assert.deepEqual(events(), []);
    },
  },
  {
    claim: "lists the events of one local day by time, those without a time first",
    check: async ({ calendar, addDayEvent, remove }) => {
      const at = (id: string, title: string, start: string, end: string): CalendarEvent => ({
        ...dentist,
        id,
        title,
        start: `2027-01-${start}:00.000Z`,
        end: `2027-01-${end}:00.000Z`,
      });
      const events = [
        // Local time is two hours ahead: 12 January is 11T22:00 to 12T22:00.
        at("aaaaa1", "Late", "12T20:00", "12T21:00"),
        dentist,
        at("aaaaa2", "Deleted", "12T10:00", "12T11:00"),
        at("aaaaa3", "Ends as the day begins", "11T21:00", "11T22:00"),
        at("aaaaa4", "Begins as the day ends", "12T22:00", "12T23:00"),
        at("aaaaa5", "Overnight", "11T21:00", "12T04:00"),
      ];
      for (const event of events) {
        await calendar.create(event);
      }
      remove("aaaaa2");
      addDayEvent({ title: "Birthday", first: "2027-01-12", last: "2027-01-12" });
      addDayEvent({ title: "Holiday", first: "2027-01-10", last: "2027-01-14" });
      addDayEvent({ title: "Before", first: "2027-01-11", last: "2027-01-11" });
      addDayEvent({ title: "After", first: "2027-01-13", last: "2027-01-13" });
      const found = await calendar.on("2027-01-12", "Europe/Kyiv");
      assert.deepEqual(found.slice(0, 2).map(({ title }) => title).sort(), ["Birthday", "Holiday"]);
      assert.ok(found.slice(0, 2).every(({ time }) => time === undefined));
      assert.deepEqual(found.slice(2), [
        { title: "Overnight", time: { start: "2027-01-11T21:00:00.000Z", end: "2027-01-12T04:00:00.000Z" } },
        { title: "Dentist", time: { start: dentist.start, end: dentist.end } },
        { title: "Late", time: { start: "2027-01-12T20:00:00.000Z", end: "2027-01-12T21:00:00.000Z" } },
      ]);
    },
  },
  {
    claim: "tells a day without events from a calendar that cannot be read",
    check: async ({ calendar, disconnect }) => {
      assert.deepEqual(await calendar.on("2027-01-12", "Europe/Kyiv"), []);
      disconnect();
      await assert.rejects(
        calendar.on("2027-01-12", "Europe/Kyiv"),
        (error) => error instanceof ConnectorError && error.retryable,
      );
    },
  },
];
