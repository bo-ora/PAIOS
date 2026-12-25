/**
 * Google's token endpoint, calendar, and mail, behind the fetch boundary. It follows
 * the documented rules strictly, so that a request Google would refuse fails
 * here too.
 */
import * as assert from "node:assert/strict";
import { createHash } from "node:crypto";

import type { FetchLike } from "../../src/paios/http-fetch.js";
import { jsonResponse, textBody } from "./telegram-fakes.js";

export const tokenHost = "oauth2.googleapis.com";
export const calendarHost = "www.googleapis.com";
export const mailHost = "gmail.googleapis.com";

export const googleClient = {
  clientId: "fake-client.apps.googleusercontent.com",
  clientSecret: "fake-client-secret",
};
export const googleCredentials = {
  ...googleClient,
  refreshToken: "1//fake-refresh-token",
};
export const eventsScope = "https://www.googleapis.com/auth/calendar.events.owned";
export const mailScope = "https://www.googleapis.com/auth/gmail.readonly";

export interface GoogleEvent {
  id: string;
  status: "confirmed" | "cancelled";
  summary: string;
  start: { dateTime: string; timeZone: string };
  end: { dateTime: string; timeZone: string };
  attendees?: { self?: boolean; responseStatus: string }[];
}

/** An event without a time; the end is the day after the last one. */
export interface GoogleDayEvent {
  id: string;
  status: "confirmed";
  summary: string;
  start: { date: string };
  end: { date: string };
}

export interface GoogleMail {
  id: string;
  from: string;
  /** Null for a mail that has no subject line at all. */
  subject: string | null;
  receivedAt: string;
  labels: string[];
}

type Response = Awaited<ReturnType<FetchLike>>;

/** An error body as the calendar API writes it. */
export function googleError(status: number, reason: string): Response {
  return jsonResponse(
    { error: { code: status, message: `about ${reason}`, errors: [{ reason }] } },
    { ok: false, status },
  );
}

export class FakeGoogle {
  readonly events = new Map<string, GoogleEvent>();
  readonly dayEvents: GoogleDayEvent[] = [];
  readonly mail: GoogleMail[] = [];
  /** Google may put fewer items on a page than it was asked for. */
  pageSize = 100;
  /** Every request, as method and host with path. */
  readonly requests: string[] = [];
  /** How many of them got an answer. */
  answered = 0;
  isReachable = true;
  /** Hosts that are away while the others answer. */
  readonly unreachable = new Set<string>();
  /** What the person allows on the consent page. */
  grantedScope = `${eventsScope} ${mailScope}`;
  /** Answers for the next calendar requests, instead of the real ones. */
  readonly calendarAnswers: (Response | Error)[] = [];
  readonly mailAnswers: (Response | Error)[] = [];
  /** Like `calendarAnswers`, but the event is created all the same. */
  readonly lostAnswers: Error[] = [];
  readonly tokenAnswers: (Response | Error)[] = [];
  /** What each access token may be used for. */
  readonly #accessTokens = new Map<string, string[]>();
  #issued = 0;
  /** The code of a consent, with what the app must show to use it. */
  readonly #codes = new Map<string, { challenge: string; redirectUri: string }>();

  /** The person opens the address and allows it; returns where Google sends them. */
  consent(address: string): string {
    const url = new URL(address);
    assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    const { searchParams: given } = url;
    assert.equal(given.get("client_id"), googleClient.clientId);
    assert.equal(given.get("response_type"), "code");
    assert.equal(given.get("code_challenge_method"), "S256");
    assert.ok((given.get("scope") ?? "").length > 0);
    const redirectUri = given.get("redirect_uri") ?? "";
    assert.match(redirectUri, /^http:\/\/127\.0\.0\.1:\d+$/);
    const code = `4/code-${String(this.#codes.size + 1)}`;
    this.#codes.set(code, { challenge: given.get("code_challenge") ?? "", redirectUri });
    const back = new URL(redirectUri);
    back.searchParams.set("state", given.get("state") ?? "");
    back.searchParams.set("code", code);
    return back.href;
  }

  /** Every access token given out so far stops working. */
  expireAccessTokens(): void {
    this.#accessTokens.clear();
  }

  readonly fetch: FetchLike = async (url, init) => {
    const { hostname, pathname } = new URL(url);
    this.requests.push(`${init?.method ?? "GET"} ${hostname}${pathname}`);
    // Later than the call itself, as with a real network.
    await Promise.resolve();
    if (!this.isReachable || this.unreachable.has(hostname)) {
      throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } });
    }
    const [queue, answer] =
      hostname === tokenHost
        ? [this.tokenAnswers, () => this.#token(init)]
        : hostname === mailHost
          ? [this.mailAnswers, () => this.#mail(url, init)]
          : [this.calendarAnswers, () => this.#calendar(url, init)];
    const queued = queue.shift();
    if (queued instanceof Error) {
      throw queued;
    }
    const response = queued ?? answer();
    if (hostname === calendarHost) {
      const lost = this.lostAnswers.shift();
      if (lost !== undefined) {
        throw lost;
      }
    }
    this.answered += 1;
    return response;
  };

  #token(init: Parameters<FetchLike>[1]): Response {
    assert.equal(init?.method, "POST");
    assert.equal(init.headers?.["content-type"], "application/x-www-form-urlencoded");
    const form = new URLSearchParams(textBody(init));
    const refuse = (error: string): Response => jsonResponse({ error }, { ok: false, status: 400 });
    if (
      form.get("client_id") !== googleClient.clientId ||
      form.get("client_secret") !== googleClient.clientSecret
    ) {
      return jsonResponse({ error: "invalid_client" }, { ok: false, status: 401 });
    }
    const isSignIn = form.get("grant_type") === "authorization_code";
    if (isSignIn) {
      const consent = this.#codes.get(form.get("code") ?? "");
      this.#codes.delete(form.get("code") ?? "");
      const challenge = createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url");
      if (consent?.challenge !== challenge || consent.redirectUri !== form.get("redirect_uri")) {
        return refuse("invalid_grant");
      }
    } else if (
      form.get("grant_type") !== "refresh_token" ||
      form.get("refresh_token") !== googleCredentials.refreshToken
    ) {
      return refuse("invalid_grant");
    }
    this.#issued += 1;
    const accessToken = `fake-access-token-${String(this.#issued)}`;
    this.#accessTokens.set(accessToken, this.grantedScope.split(" "));
    return jsonResponse({
      access_token: accessToken,
      expires_in: 3599,
      scope: this.grantedScope,
      token_type: "Bearer",
      ...(isSignIn ? { refresh_token: googleCredentials.refreshToken } : {}),
    });
  }

  /** Why the request may not have what it asks for, if so. */
  #refusal(init: Parameters<FetchLike>[1], scope: string): Response | undefined {
    const [, token = ""] = /^Bearer (.+)$/.exec(init?.headers?.authorization ?? "") ?? [];
    const scopes = this.#accessTokens.get(token);
    if (scopes === undefined) {
      return googleError(401, "authError");
    }
    return scopes.includes(scope) ? undefined : googleError(403, "insufficientPermissions");
  }

  /** One page of the items, and where the next one begins. */
  #page<T>(items: T[], asked: URLSearchParams): { page: T[]; nextPageToken?: string } {
    const from = Number(asked.get("pageToken") ?? "0");
    const to = from + this.pageSize;
    return {
      page: items.slice(from, to),
      ...(to < items.length ? { nextPageToken: String(to) } : {}),
    };
  }

  /**
   * https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages
   * A mail is given without its text, which nothing here may ask for.
   */
  #mail(url: string, init: Parameters<FetchLike>[1]): Response {
    const refusal = this.#refusal(init, mailScope);
    if (refusal !== undefined) {
      return refusal;
    }
    assert.equal(init?.method ?? "GET", "GET");
    const { pathname, searchParams: asked } = new URL(url);
    const [, id] = /^\/gmail\/v1\/users\/me\/messages(?:\/([^/]+))?$/.exec(pathname) ?? [];
    if (id !== undefined) {
      assert.equal(asked.get("format"), "metadata");
      const wanted = asked.getAll("metadataHeaders");
      const found = this.mail.find((mail) => mail.id === id);
      if (found === undefined) {
        return googleError(404, "notFound");
      }
      const headers = [
        { name: "From", value: found.from },
        ...(found.subject === null ? [] : [{ name: "Subject", value: found.subject }]),
      ].filter(({ name }) => wanted.includes(name));
      return jsonResponse({
        id,
        threadId: id,
        labelIds: found.labels,
        internalDate: String(Date.parse(found.receivedAt)),
        payload: { mimeType: "text/plain", headers },
      });
    }
    assert.ok(pathname.endsWith("/messages"));
    const [, seconds] = /^in:inbox is:unread after:(\d+)$/.exec(asked.get("q") ?? "") ?? [];
    assert.ok(seconds !== undefined, "a search that this fake does not know");
    const { page, nextPageToken } = this.#page(
      this.mail
        .filter(
          ({ labels, receivedAt }) =>
            labels.includes("INBOX") &&
            labels.includes("UNREAD") &&
            Date.parse(receivedAt) >= Number(seconds) * 1_000,
        )
        .sort((one, other) => Date.parse(other.receivedAt) - Date.parse(one.receivedAt)),
      asked,
    );
    return jsonResponse({
      // Google leaves the list out when it is empty.
      ...(page.length === 0
        ? {}
        : { messages: page.map((mail) => ({ id: mail.id, threadId: mail.id })) }),
      ...(nextPageToken === undefined ? {} : { nextPageToken }),
      resultSizeEstimate: page.length,
    });
  }

  /** https://developers.google.com/workspace/calendar/api/v3/reference/events/list */
  #eventList(asked: URLSearchParams): Response {
    const [from = "", to = ""] = ["timeMin", "timeMax"].map((name) => {
      const value = asked.get(name) ?? "";
      assert.match(value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/);
      return value;
    });
    assert.ok(Date.parse(from) < Date.parse(to));
    assert.equal(asked.get("singleEvents"), "true");
    assert.equal(asked.get("orderBy"), "startTime");
    // This calendar is in the zone of its days: +02:00 in winter.
    const edge = (one: { date: string } | { dateTime: string }): number =>
      Date.parse("date" in one ? `${one.date}T00:00:00+02:00` : one.dateTime);
    const { page, nextPageToken } = this.#page(
      [...this.dayEvents, ...this.events.values()]
        .filter(
          ({ status, start, end }) =>
            status !== "cancelled" && edge(end) > Date.parse(from) && edge(start) < Date.parse(to),
        )
        .sort((one, other) => edge(one.start) - edge(other.start)),
      asked,
    );
    return jsonResponse({
      kind: "calendar#events",
      items: page,
      ...(nextPageToken === undefined ? {} : { nextPageToken }),
    });
  }

  #calendar(url: string, init: Parameters<FetchLike>[1]): Response {
    const { hostname, pathname, searchParams } = new URL(url);
    assert.equal(hostname, calendarHost);
    const refusal = this.#refusal(init, eventsScope);
    if (refusal !== undefined) {
      return refusal;
    }
    const [, id] = /^\/calendar\/v3\/calendars\/primary\/events(?:\/([^/]+))?$/.exec(pathname) ?? [];
    if (id !== undefined) {
      const event = this.events.get(id);
      return event === undefined ? googleError(404, "notFound") : jsonResponse(event);
    }
    assert.ok(pathname.endsWith("/events"));
    if ((init?.method ?? "GET") === "GET") {
      return this.#eventList(searchParams);
    }
    assert.equal(init?.method, "POST");
    assert.equal(init.headers?.["content-type"], "application/json");
    const event = JSON.parse(textBody(init)) as Omit<GoogleEvent, "status">;
    const instants = [event.start, event.end].map(({ dateTime }) => {
      assert.match(dateTime, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/);
      return Date.parse(dateTime);
    });
    if (!/^[a-v0-9]{5,1024}$/.test(event.id) || (instants[0] ?? 0) > (instants[1] ?? 0)) {
      return googleError(400, "invalid");
    }
    if (this.events.has(event.id)) {
      return googleError(409, "duplicate");
    }
    // Google answers in the time zone of the calendar, not in the one given.
    const inOffset = ({ dateTime, timeZone }: GoogleEvent["start"]): GoogleEvent["start"] => ({
      dateTime: new Date(Date.parse(dateTime) + 3_600_000).toISOString().replace(".000Z", "+01:00"),
      timeZone,
    });
    const stored: GoogleEvent = {
      ...event,
      status: "confirmed",
      start: inOffset(event.start),
      end: inOffset(event.end),
    };
    this.events.set(event.id, stored);
    return jsonResponse(stored);
  }
}
