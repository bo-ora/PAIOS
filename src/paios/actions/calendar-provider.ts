/** The calendar boundary (ADR-0009 §7): no Google name crosses it. */
export interface CalendarEvent {
  /** 5 to 64 characters of `0-9a-f`, chosen by the caller. */
  id: string;
  title: string;
  /** Instants in UTC, as `2027-01-12T07:30:00.000Z`. */
  start: string;
  end: string;
  /** The zone the event was meant in. */
  timeZone: string;
}

/** An event as a day shows it. */
export interface CalendarEntry {
  title: string;
  /** Instants in UTC; absent for an event that has no time. */
  time?: { start: string; end: string };
}

export interface CalendarProvider {
  /**
   * What takes place on a local day (`YYYY-MM-DD`), by time, events without one
   * first. A known failure rejects with `ConnectorError`.
   */
  on(date: string, timeZone: string): Promise<CalendarEntry[]>;
  /**
   * Creates the event, or finds the one that already has this id, and returns
   * what the calendar holds. A deleted event is not created again. A known
   * failure rejects with `ConnectorError`.
   */
  create(event: CalendarEvent): Promise<CalendarEvent>;
}
