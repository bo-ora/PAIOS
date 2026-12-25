import { createHash, randomBytes } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { ConnectorError } from "../connector-error.js";
import type { FetchLike, FetchResponse } from "../http-fetch.js";
import { setting } from "../settings.js";

/**
 * Sign-in with Google for an app on the owner's own machine: the browser brings
 * a code back to a port of this machine, and the code is exchanged for a token
 * that lasts (ADR-0009 §7, §8).
 * https://developers.google.com/identity/protocols/oauth2/native-app
 */

export interface GoogleClient {
  clientId: string;
  clientSecret: string;
}

export interface GoogleCredentials extends GoogleClient {
  refreshToken: string;
}

/**
 * Events of calendars the owner has, and reading mail: a narrower permission
 * for mail does not let an app search by date. Nothing else of the account.
 */
const scopes = {
  "the calendar": "https://www.googleapis.com/auth/calendar.events.owned",
  email: "https://www.googleapis.com/auth/gmail.readonly",
};

const consentUrl = "https://accounts.google.com/o/oauth2/v2/auth";
const tokenUrl = "https://oauth2.googleapis.com/token";
const requestTimeoutMs = 15_000;
/** A token this close to its end is replaced before it is used. */
const reserveMs = 60_000;

/** Failures that come before anything was sent. */
const neverSent = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
]);

export const signInAgain =
  "The Google sign-in does not work any more. The owner can renew it with ./paios assistant google-login.";

/** Sends one request; a lost connection becomes a `ConnectorError`. */
export async function callGoogle(
  fetch: FetchLike,
  url: string,
  init: NonNullable<Parameters<FetchLike>[1]>,
): Promise<FetchResponse> {
  try {
    return await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
  } catch (error) {
    const { cause } = error as { cause?: { code?: unknown } | null };
    throw neverSent.has(String(cause?.code))
      ? new ConnectorError("Google cannot be reached.", { retryable: true })
      : new ConnectorError("The connection to Google was lost.", {
          retryable: true,
          mayHaveHappened: true,
        });
  }
}

/** The body as an object; an empty one when it is something else. */
export async function bodyOf(
  response: FetchResponse,
): Promise<Record<string, unknown>> {
  const body = await response.json().catch(() => undefined);
  return typeof body === "object" && body !== null
    ? (body as Record<string, unknown>)
    : {};
}

/** Asks for tokens. Nothing in the account changes, whatever becomes of it. */
async function requestToken(
  fetch: FetchLike,
  { clientId, clientSecret }: GoogleClient,
  fields: Record<string, string>,
): Promise<Record<string, unknown>> {
  let response;
  try {
    response = await callGoogle(fetch, tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        ...fields,
      }).toString(),
    });
  } catch (error) {
    throw error instanceof ConnectorError
      ? new ConnectorError(error.message, { retryable: error.retryable })
      : error;
  }
  const body = await bodyOf(response);
  if (response.ok) {
    return body;
  }
  if (body.error === "invalid_grant") {
    throw new ConnectorError(signInAgain, { retryable: false });
  }
  if (
    body.error === "invalid_client" ||
    body.error === "unauthorized_client"
  ) {
    throw new ConnectorError(
      `Google does not know this app. Check ${setting.googleClientId} and ${setting.googleClientSecret}.`,
      { retryable: false },
    );
  }
  throw new ConnectorError(
    `Google refused the sign-in (status ${String(response.status)}).`,
    { retryable: response.status === 429 || response.status >= 500 },
  );
}

export interface GoogleAuth {
  /** A token for one request; rejects with `ConnectorError`. */
  accessToken(): Promise<string>;
  /** Google refused this token, so the next call gets a new one. */
  discard(token: string): void;
}

export function createGoogleAuth({
  credentials,
  fetch,
  now = Date.now,
}: {
  credentials: GoogleCredentials;
  fetch: FetchLike;
  now?: () => number;
}): GoogleAuth {
  let held: { token: string; endsAt: number } | undefined;
  return {
    async accessToken() {
      if (held !== undefined && now() < held.endsAt - reserveMs) {
        return held.token;
      }
      const askedAt = now();
      const { access_token: token, expires_in: seconds } = await requestToken(
        fetch,
        credentials,
        {
          grant_type: "refresh_token",
          refresh_token: credentials.refreshToken,
        },
      );
      if (typeof token !== "string" || token === "") {
        throw new ConnectorError("Google gave no usable answer.", {
          retryable: true,
        });
      }
      held = {
        token,
        endsAt: askedAt + (typeof seconds === "number" ? seconds : 0) * 1_000,
      };
      return token;
    },
    discard(token) {
      if (held?.token === token) {
        held = undefined;
      }
    },
  };
}

/** Why a sign-in did not come about, in fixed words. */
export class GoogleSignInError extends Error {}

const signInTimeoutMs = 10 * 60 * 1_000;

function answer(response: ServerResponse, status: number, text: string): void {
  response.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    connection: "close",
  });
  response.end(`${text}\n`);
}

/**
 * Has the owner sign in with a browser on this machine, and returns the refresh
 * token. Only an answer that carries the secret of this very sign-in counts.
 */
export async function signInToGoogle({
  client,
  fetch,
  show,
  signal,
  timeoutMs = signInTimeoutMs,
}: {
  client: GoogleClient;
  fetch: FetchLike;
  /** Gives the owner the address to open. */
  show: (address: string) => void;
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
}): Promise<string> {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    // This machine only: nobody else on the network can bring an answer.
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  const redirectUri = `http://127.0.0.1:${String(port)}`;

  const exchange = async (code: string): Promise<string> => {
    const { refresh_token: token, scope } = await requestToken(fetch, client, {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    });
    // The consent page lets a person leave out a part of what was asked for.
    const granted = String(scope).split(" ");
    const missing = Object.entries(scopes)
      .filter(([, wanted]) => !granted.includes(wanted))
      .map(([name]) => name);
    if (missing.length > 0) {
      throw new GoogleSignInError(
        `Google was not allowed to give access to ${missing.join(" and ")}. Sign in again and leave everything ticked.`,
      );
    }
    if (typeof token !== "string" || token === "") {
      throw new GoogleSignInError("Google gave no lasting token. Sign in again.");
    }
    return token;
  };

  const ending = AbortSignal.any([
    AbortSignal.timeout(timeoutMs),
    ...(signal === undefined ? [] : [signal]),
  ]);
  try {
    return await new Promise<string>((resolve, reject) => {
      const giveUp = (): void => {
        reject(
          new GoogleSignInError("The sign-in was stopped, or its time ran out."),
        );
      };
      if (ending.aborted) {
        giveUp();
        return;
      }
      ending.addEventListener("abort", giveUp, { once: true });
      server.on("error", reject);
      let isTaken = false;
      server.on("request", (request, response) => {
        const asked = request.url ?? "/";
        // `//` is no address, and any program of this machine may send it.
        if (!URL.canParse(asked, redirectUri)) {
          answer(response, 400, "This is no address.");
          return;
        }
        const { pathname, searchParams } = new URL(asked, redirectUri);
        if (pathname !== "/") {
          answer(response, 404, "Nothing is here.");
          return;
        }
        const code = searchParams.get("code");
        if (
          isTaken ||
          searchParams.get("state") !== state ||
          (code === null && !searchParams.has("error"))
        ) {
          answer(response, 400, "This does not belong to the open sign-in.");
          return;
        }
        isTaken = true;
        const outcome =
          code === null || searchParams.has("error")
            ? Promise.reject(
                new GoogleSignInError("The access was not allowed at Google."),
              )
            : exchange(code);
        outcome.then(
          (token) => {
            answer(response, 200, "PAIOS is signed in. You can close this page.");
            resolve(token);
          },
          (error: unknown) => {
            answer(response, 200, "The sign-in failed. The terminal says why.");
            reject(error instanceof Error ? error : new Error("unknown"));
          },
        );
      });
      const address = new URL(consentUrl);
      address.search = new URLSearchParams({
        client_id: client.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: Object.values(scopes).join(" "),
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        state,
      }).toString();
      show(address.href);
    });
  } finally {
    server.close();
  }
}
