import type {
  CalendarEntry,
  CalendarEvent,
  CalendarProvider,
} from "../actions/calendar-provider.js";
import { ConnectorError } from "../connector-error.js";
import type { FetchLike } from "../http-fetch.js";
import { addDays, startOfDay } from "../time-zone.js";
import { bodyOf, signInAgain, type GoogleAuth } from "./auth.js";
import {
  readPages,
  refusal,
  send,
  unusable,
  type GoogleService,
} from "./request.js";

/**
 * The owner's main Google calendar.
 * https://developers.google.com/workspace/calendar/api/v3/reference/events
 */

const eventsUrl =
  "https://www.googleapis.com/calendar/v3/calendars/primary/events";

/** What the calendar holds, which a person may have changed since. */
function heldEvent(
  body: Record<string, unknown>,
  { id, timeZone }: CalendarEvent,
): CalendarEvent {
  const { status, summary, start, end } = body as {
    status?: unknown;
    summary?: unknown;
    start?: { dateTime?: unknown } | null;
    end?: { dateTime?: unknown } | null;
  };
  if (status === "cancelled") {
    throw new ConnectorError("This event was deleted from the calendar.", {
      retryable: false,
    });
  }
  const [from, to] = [start, end].map((edge) =>
    Date.parse(String(edge?.dateTime)),
  );
  if (
    body.id !== id ||
    from === undefined ||
    to === undefined ||
    Number.isNaN(from) ||
    Number.isNaN(to)
  ) {
    throw unusable;
  }
  return {
    id,
    title: typeof summary === "string" ? summary : "",
    start: new Date(from).toISOString(),
    end: new Date(to).toISOString(),
    timeZone,
  };
}

interface Listed {
  summary?: unknown;
  start?: { date?: unknown; dateTime?: unknown } | null;
  end?: { date?: unknown; dateTime?: unknown } | null;
  attendees?: { self?: unknown; responseStatus?: unknown }[];
}

/** One line of the day; undefined for an event that is not a part of it. */
function toEntry(event: Listed, date: string): CalendarEntry | undefined {
  const { summary, start, end, attendees } = event;
  const title = typeof summary === "string" ? summary : "";
  const isDeclined =
    Array.isArray(attendees) &&
    attendees.some(
      ({ self, responseStatus }) =>
        self === true && responseStatus === "declined",
    );
  if (typeof start?.date === "string" && typeof end?.date === "string") {
    // Its days are those of the calendar's own zone, which may be another one.
    return isDeclined || start.date > date || end.date <= date
      ? undefined
      : { title };
  }
  const [from, to] = [start, end].map((edge) =>
    Date.parse(String(edge?.dateTime)),
  );
  if (from === undefined || to === undefined || Number.isNaN(from + to)) {
    throw unusable;
  }
  return isDeclined
    ? undefined
    : {
        title,
        time: {
          start: new Date(from).toISOString(),
          end: new Date(to).toISOString(),
        },
      };
}

export function createGoogleCalendar(given: {
  auth: GoogleAuth;
  fetch: FetchLike;
}): CalendarProvider {
  const service: GoogleService = { ...given, name: "Google Calendar" };

  /** The event is known to exist, so a failure to read it is not its absence. */
  async function find(event: CalendarEvent): Promise<CalendarEvent> {
    let failure: ConnectorError;
    try {
      const response = await send(service, `${eventsUrl}/${event.id}`);
      if (response.ok) {
        return heldEvent(await bodyOf(response), event);
      }
      failure = await refusal(service, response, "the event");
    } catch (error) {
      if (
        !(error instanceof ConnectorError) ||
        (!error.retryable && error.message !== signInAgain)
      ) {
        throw error;
      }
      failure = error;
    }
    throw new ConnectorError(failure.message, {
      retryable: failure.retryable,
      mayHaveHappened: true,
    });
  }

  return {
    async on(date, timeZone) {
      const pages = await readPages(service, eventsUrl, {
        timeMin: startOfDay(date, timeZone).toISOString(),
        timeMax: startOfDay(addDays(date, 1), timeZone).toISOString(),
        singleEvents: "true",
        orderBy: "startTime",
      });
      const entries = pages.flatMap(({ items }) => {
        if (!Array.isArray(items)) {
          throw unusable;
        }
        return (items as Listed[]).map((event) => toEntry(event, date));
      });
      const found = entries.filter((entry) => entry !== undefined);
      return [
        ...found.filter(({ time }) => time === undefined),
        ...found.filter(({ time }) => time !== undefined),
      ];
    },

    async create(event) {
      const { id, title, start, end, timeZone } = event;
      const response = await send(service, eventsUrl, {
        id,
        summary: title,
        start: { dateTime: start, timeZone },
        end: { dateTime: end, timeZone },
      });
      if (response.status === 409) {
        return find(event);
      }
      if (!response.ok) {
        throw await refusal(service, response, "the event");
      }
      return heldEvent(await bodyOf(response), event);
    },
  };
}
