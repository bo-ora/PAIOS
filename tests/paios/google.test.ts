import * as assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import type { CalendarEvent } from "../../src/paios/actions/calendar-provider.js";
import { ConnectorError } from "../../src/paios/connector-error.js";
import {
  createGoogleAuth,
  GoogleSignInError,
  signInToGoogle,
  type GoogleAuth,
} from "../../src/paios/google/auth.js";
import { createGoogleCalendar } from "../../src/paios/google/calendar.js";
import { createGmail } from "../../src/paios/google/gmail.js";
import { storeSetting } from "../../src/paios/settings-file.js";
import { addDays } from "../../src/paios/time-zone.js";
import {
  calendarContract,
  FakeCalendar,
  type CalendarBench,
} from "./calendar-contract.js";
import { emailContract, FakeEmail, type EmailBench } from "./email-contract.js";
import {
  eventsScope,
  FakeGoogle,
  googleClient,
  googleCredentials,
  googleError,
  mailScope,
  type GoogleEvent,
} from "./fake-google.js";
import { jsonResponse } from "./telegram-fakes.js";

const root = mkdtempSync(join(tmpdir(), "paios-google-"));
after(() => {
  rmSync(root, { recursive: true, force: true });
});

const start = Date.parse("2026-12-24T10:00:00.000Z");
const meeting: CalendarEvent = {
  id: "abcdef",
  title: "Meeting",
  start: "2027-01-12T07:30:00.000Z",
  end: "2027-01-12T08:30:00.000Z",
  timeZone: "Europe/Kyiv",
};

function connect(credentials = googleCredentials): {
  google: FakeGoogle;
  auth: GoogleAuth;
  calendar: ReturnType<typeof createGoogleCalendar>;
  email: ReturnType<typeof createGmail>;
  /** Moves the clock on by so many seconds. */
  pass: (seconds: number) => void;
} {
  const google = new FakeGoogle();
  let now = start;
  const auth = createGoogleAuth({ credentials, fetch: google.fetch, now: () => now });
  return {
    google,
    auth,
    calendar: createGoogleCalendar({ auth, fetch: google.fetch }),
    email: createGmail({ auth, fetch: google.fetch }),
    pass: (seconds) => {
      now += seconds * 1_000;
    },
  };
}

function eventOf({ id, summary, start: from, end }: GoogleEvent): CalendarEvent {
  return {
    id,
    title: summary,
    start: new Date(from.dateTime).toISOString(),
    end: new Date(end.dateTime).toISOString(),
    timeZone: from.timeZone,
  };
}

const benches: Record<string, () => CalendarBench> = {
  "the calendar in memory": () => {
    const calendar = new FakeCalendar();
    return {
      calendar,
      events: () => [...calendar.held.values()].filter((event) => event !== null),
      addDayEvent: (event) => calendar.dayEvents.push(event),
      disconnect: () => {
        calendar.isReachable = false;
      },
      remove: (id) => calendar.held.set(id, null),
    };
  },
  "the Google calendar": () => {
    const { google, calendar } = connect();
    return {
      calendar,
      events: () =>
        [...google.events.values()]
          .filter(({ status }) => status === "confirmed")
          .map(eventOf),
      addDayEvent: ({ title, first, last }) =>
        google.dayEvents.push({
          id: `day${String(google.dayEvents.length)}`,
          status: "confirmed",
          summary: title,
          start: { date: first },
          end: { date: addDays(last, 1) },
        }),
      disconnect: () => {
        google.isReachable = false;
      },
      remove: (id) => {
        const event = google.events.get(id);
        assert.ok(event !== undefined);
        google.events.set(id, { ...event, status: "cancelled" });
      },
    };
  },
};
for (const [name, bench] of Object.entries(benches)) {
  for (const { claim, check } of calendarContract) {
    test(`${name} ${claim}`, () => check(bench()));
  }
}

const tokenRequest = "POST oauth2.googleapis.com/token";
const tokenRequests = ({ requests }: FakeGoogle): number =>
  requests.filter((request) => request === tokenRequest).length;

test("an access token is used until shortly before it ends", async () => {
  const { google, calendar, pass } = connect();
  await calendar.create(meeting);
  await calendar.create({ ...meeting, id: "abcde1" });
  assert.equal(tokenRequests(google), 1);
  pass(3_550);
  await calendar.create({ ...meeting, id: "abcde2" });
  assert.equal(tokenRequests(google), 2);
});

test("a refused access token is replaced once", async () => {
  const { google, calendar } = connect();
  await calendar.create(meeting);
  google.expireAccessTokens();
  await calendar.create({ ...meeting, id: "abcde1" });
  assert.equal(google.events.size, 2);

  google.calendarAnswers.push(googleError(401, "authError"), googleError(401, "authError"));
  await assert.rejects(
    calendar.create({ ...meeting, id: "abcde2" }),
    (error) => error instanceof ConnectorError && !error.retryable && error.message.includes('google-login'),
  );
  assert.equal(google.events.size, 2);
});

/** What the calendar says about a failure. */
async function failure(
  arrange: (google: FakeGoogle) => void,
  credentials = googleCredentials,
): Promise<Pick<ConnectorError, "message" | "retryable" | "mayHaveHappened">> {
  const { google, calendar } = connect(credentials);
  arrange(google);
  try {
    await calendar.create(meeting);
  } catch (error) {
    assert.ok(error instanceof ConnectorError);
    const { message, retryable, mayHaveHappened } = error;
    return { message, retryable, mayHaveHappened };
  }
  return assert.fail("The event was created.");
}

test("a sign-in that ended says how to sign in again", async () => {
  const ended = await failure(() => undefined, { ...googleCredentials, refreshToken: "revoked" });
  assert.match(ended.message, /google-login/);
  assert.ok(!ended.retryable && !ended.mayHaveHappened);
  const unknown = await failure(() => undefined, { ...googleCredentials, clientSecret: "wrong" });
  assert.match(unknown.message, /GOOGLE_CLIENT_ID.*GOOGLE_CLIENT_SECRET/);
  assert.ok(!unknown.retryable && !unknown.mayHaveHappened);
});

test("each refusal of Google is told apart", async () => {
  const answers: [number, string, RegExp, boolean, boolean][] = [
    [403, "accessNotConfigured", /API is not enabled/, false, false],
    [403, "insufficientPermissions", /google-login/, false, false],
    [403, "rateLimitExceeded", /busy/, true, false],
    [429, "rateLimitExceeded", /busy/, true, false],
    [400, "invalid", /refused.*400/, false, false],
    [503, "backendError", /503/, true, true],
  ];
  for (const [status, reason, message, retryable, mayHaveHappened] of answers) {
    const told = await failure((google) => google.calendarAnswers.push(googleError(status, reason)));
    assert.match(told.message, message);
    assert.deepEqual([told.retryable, told.mayHaveHappened], [retryable, mayHaveHappened], reason);
    // Only fixed words may reach the log and the chat.
    assert.doesNotMatch(told.message, /about/);
  }
});

test("a connection lost on the way leaves open whether the event exists", async () => {
  const lost = await failure((google) => google.lostAnswers.push(new TypeError("terminated")));
  assert.ok(lost.retryable && lost.mayHaveHappened);
  const garbled = await failure((google) => google.calendarAnswers.push(jsonResponse("hello")));
  assert.ok(garbled.retryable && garbled.mayHaveHappened);
  // Getting a token creates nothing, whatever becomes of the answer.
  const noToken = await failure((google) => google.tokenAnswers.push(new TypeError("terminated")));
  assert.ok(noToken.retryable && !noToken.mayHaveHappened);
});

test("an event that exists but cannot be read back is not called missing", async () => {
  const { google, calendar } = connect();
  await calendar.create(meeting);
  google.calendarAnswers.push(googleError(409, "duplicate"), googleError(400, "invalid"));
  await assert.rejects(
    calendar.create(meeting),
    (error) => error instanceof ConnectorError && error.mayHaveHappened,
  );
});

/** Signs in with a person who does as told with the address shown. */
function signIn(
  google: FakeGoogle,
  person: (address: string) => Promise<void>,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<string> {
  let acted: Promise<void> | undefined;
  return signInToGoogle({
    client: googleClient,
    fetch: google.fetch,
    show: (address) => {
      acted = person(address);
    },
    ...options,
  }).finally(() => acted);
}

const visit = async (address: string): Promise<number> => {
  const response = await fetch(address);
  await response.text();
  return response.status;
};

test("a sign-in returns the lasting token", async () => {
  const google = new FakeGoogle();
  const token = await signIn(google, async (address) => {
    assert.equal(await visit(google.consent(address)), 200);
  });
  assert.equal(token, googleCredentials.refreshToken);
});

test("an answer that this sign-in did not ask for is ignored", async () => {
  const google = new FakeGoogle();
  const token = await signIn(google, async (address) => {
    const back = google.consent(address);
    const forged = new URL(back);
    forged.searchParams.set("state", "guess");
    assert.equal(await visit(forged.href), 400);
    assert.equal(await visit(new URL("/favicon.ico", back).href), 404);
    assert.equal(await visit(back), 200);
  });
  assert.equal(token, googleCredentials.refreshToken);
});

test("a request without a readable address does not end the sign-in", async () => {
  const google = new FakeGoogle();
  const token = await signIn(google, async (address) => {
    const back = google.consent(address);
    const { hostname, port } = new URL(back);
    // `fetch` would tidy the address up before it is sent.
    const status = await new Promise((resolve, reject) => {
      get({ hostname, port, path: "//" }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on("error", reject);
    });
    assert.equal(status, 400);
    assert.equal(await visit(back), 200);
  });
  assert.equal(token, googleCredentials.refreshToken);
});

test("a sign-in that was refused, narrowed, or left alone fails with its reason", async () => {
  const google = new FakeGoogle();
  await assert.rejects(
    signIn(google, async (address) => {
      const back = new URL(google.consent(address));
      back.searchParams.delete("code");
      back.searchParams.set("error", "access_denied");
      await visit(back.href);
    }),
    (error) => error instanceof GoogleSignInError && error.message.includes('not allowed'),
  );
  for (const [granted, left] of [
    ["openid", "the calendar and email"],
    [mailScope, "the calendar"],
    [eventsScope, "email"],
  ] as const) {
    google.grantedScope = granted;
    let asked: string[] | undefined;
    await assert.rejects(
      signIn(google, async (address) => {
        asked = new URL(address).searchParams.get("scope")?.split(" ");
        await visit(google.consent(address));
      }),
      (error) =>
        error instanceof GoogleSignInError && error.message.includes(`access to ${left}.`),
    );
    assert.deepEqual(asked?.sort(), [eventsScope, mailScope].sort());
  }
  await assert.rejects(
    signIn(google, () => Promise.resolve(), { timeoutMs: 20 }),
    (error) => error instanceof GoogleSignInError && error.message.includes('time'),
  );
  await assert.rejects(
    signIn(google, () => Promise.resolve(), { signal: AbortSignal.abort() }),
    GoogleSignInError,
  );
});

test("a setting is stored for its owner alone and leaves the others as they were", () => {
  const folder = join(root, "new", ".local");
  const path = join(folder, "secrets.env");
  storeSetting(path, "GOOGLE_REFRESH_TOKEN", "1//first");
  assert.equal(readFileSync(path, "utf8"), "GOOGLE_REFRESH_TOKEN='1//first'\n");
  assert.equal(statSync(path).mode & 0o777, 0o600);

  writeFileSync(
    path,
    "# mine\nA=1\nexport GOOGLE_REFRESH_TOKEN=old\nB='x $& y'\nGOOGLE_REFRESH_TOKEN=older\n#GOOGLE_REFRESH_TOKEN=\nC=3",
    { mode: 0o644 },
  );
  storeSetting(path, "GOOGLE_REFRESH_TOKEN", "1//second");
  assert.equal(
    readFileSync(path, "utf8"),
    "# mine\nA=1\nB='x $& y'\n#GOOGLE_REFRESH_TOKEN=\nC=3\nGOOGLE_REFRESH_TOKEN='1//second'\n",
  );
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(folder), ["secrets.env"]);
});

test("a settings file that is a link stays one", () => {
  const folder = join(root, "linked");
  mkdirSync(folder);
  writeFileSync(join(folder, "real.env"), "A=1\n");
  symlinkSync(join(folder, "real.env"), join(folder, "secrets.env"));
  storeSetting(join(folder, "secrets.env"), "B", "2");
  assert.equal(readFileSync(join(folder, "real.env"), "utf8"), "A=1\nB='2'\n");
});

test("a value that a shell would run is not stored", () => {
  const path = join(root, "refused.env");
  for (const value of ["a'$(id)'", "a\nB=1", "", "a b"]) {
    assert.throws(() => {
      storeSetting(path, "A", value);
    }, /characters/);
  }
  assert.throws(() => statSync(path));
});

const inboxes: Record<string, () => EmailBench> = {
  "the inbox in memory": () => {
    const email = new FakeEmail();
    return {
      email,
      receive: (message, state) => {
        if (state === undefined) {
          email.unread.push(message);
        }
      },
      disconnect: () => {
        email.isReachable = false;
      },
    };
  },
  "the Gmail inbox": () => {
    const { google, email } = connect();
    google.pageSize = 5;
    return {
      email,
      receive: (message, state) =>
        google.mail.push({
          id: `mail${String(google.mail.length)}`,
          ...message,
          labels: [
            ...(state === "archived" ? [] : ["INBOX"]),
            ...(state === "read" ? [] : ["UNREAD"]),
          ],
        }),
      disconnect: () => {
        google.isReachable = false;
      },
    };
  },
};

for (const [name, bench] of Object.entries(inboxes)) {
  for (const { claim, check } of emailContract) {
    test(`${name} ${claim}`, () => check(bench()));
  }
}

test("a day of the calendar is read over all its pages, without what was declined", async () => {
  const { google, calendar } = connect();
  google.pageSize = 1;
  await calendar.create(meeting);
  await calendar.create({ ...meeting, id: "bbbbbb", title: "Lunch" });
  await calendar.create({ ...meeting, id: "cccccc", title: "Declined" });
  const declined = google.events.get("cccccc");
  assert.ok(declined !== undefined);
  google.events.set("cccccc", {
    ...declined,
    attendees: [
      { responseStatus: "accepted" },
      { self: true, responseStatus: "declined" },
    ],
  });
  const found = await calendar.on("2027-01-12", "Europe/Kyiv");
  assert.deepEqual(found.map(({ title }) => title), ["Meeting", "Lunch"]);
});

test("an answer without a usable list is a failure and not an empty day or inbox", async () => {
  const { google, calendar, email } = connect();
  google.calendarAnswers.push(jsonResponse({}), jsonResponse({ items: [{ summary: "No time" }] }));
  for (let time = 0; time < 2; time += 1) {
    await assert.rejects(calendar.on("2027-01-12", "Europe/Kyiv"), /no usable answer/);
  }
  google.mailAnswers.push(jsonResponse(["odd"]), jsonResponse({ messages: [{}] }));
  for (let time = 0; time < 2; time += 1) {
    await assert.rejects(email.unreadSince(new Date(start)), /no usable answer/);
  }
});

test("a sign-in from before email was read says to sign in again, and the calendar still works", async () => {
  const { google, calendar, email } = connect();
  google.grantedScope = eventsScope;
  await assert.rejects(
    email.unreadSince(new Date(start)),
    (error) =>
      error instanceof ConnectorError && !error.retryable && error.message.includes("google-login"),
  );
  assert.deepEqual(await calendar.on("2027-01-12", "Europe/Kyiv"), []);
});

test("Gmail that is not enabled in the project is named", async () => {
  const { google, email } = connect();
  google.mailAnswers.push(googleError(403, "accessNotConfigured"));
  await assert.rejects(email.unreadSince(new Date(start)), /^Error: The Gmail API is not enabled/);
});

test("a mail that is gone by the time it is read is left out", async () => {
  const { google, email } = connect();
  const mail = {
    from: "a@b.example",
    subject: null,
    receivedAt: "2026-12-24T11:00:00.000Z",
    labels: ["INBOX", "UNREAD"],
  };
  google.mail.push({ id: "here", ...mail });
  google.mailAnswers.push(
    jsonResponse({ messages: [{ id: "here" }, { id: "gone" }], resultSizeEstimate: 2 }),
  );
  assert.deepEqual(await email.unreadSince(new Date(start)), {
    total: 1,
    newest: [{ from: "a@b.example", subject: "", receivedAt: "2026-12-24T11:00:00.000Z" }],
  });
});
