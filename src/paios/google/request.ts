import { ConnectorError } from "../connector-error.js";
import type { FetchLike, FetchResponse } from "../http-fetch.js";
import { bodyOf, callGoogle, signInAgain, type GoogleAuth } from "./auth.js";

/** What the services of a Google account have in common. */

export interface GoogleService {
  auth: GoogleAuth;
  fetch: FetchLike;
  /** As Google calls it, such as "Google Calendar". */
  name: string;
}

export const unusable = new ConnectorError("Google gave no usable answer.", {
  retryable: true,
  mayHaveHappened: true,
});

/** Sends a request; an access token that ended early is replaced once. */
export async function send(
  { auth, fetch }: GoogleService,
  url: string,
  body?: object,
): Promise<FetchResponse> {
  const attempt = async (): Promise<[FetchResponse, string]> => {
    const token = await auth.accessToken();
    const response = await callGoogle(fetch, url, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return [response, token];
  };
  const [response, token] = await attempt();
  if (response.status !== 401) {
    return response;
  }
  auth.discard(token);
  return (await attempt())[0];
}

/** Why Google refused, by the reason it names; its message is not repeated. */
export async function refusal(
  { name }: GoogleService,
  response: FetchResponse,
  what = "the request",
): Promise<ConnectorError> {
  const { status } = response;
  const { error } = (await bodyOf(response)) as {
    error?: { errors?: { reason?: unknown }[] } | null;
  };
  const reason = Array.isArray(error?.errors)
    ? String(error.errors[0]?.reason)
    : "";
  if (status === 429 || /RateLimitExceeded$/i.test(reason)) {
    return new ConnectorError("Google is too busy with requests of this app.", {
      retryable: true,
    });
  }
  if (status >= 500) {
    return new ConnectorError(`Google failed (status ${String(status)}).`, {
      retryable: true,
      mayHaveHappened: true,
    });
  }
  if (reason === "accessNotConfigured") {
    return new ConnectorError(
      `The ${name} API is not enabled in the owner's Google project.`,
      { retryable: false },
    );
  }
  if (status === 401 || reason === "insufficientPermissions") {
    return new ConnectorError(signInAgain, { retryable: false });
  }
  return new ConnectorError(
    `Google refused ${what} (status ${String(status)}).`,
    { retryable: false },
  );
}

/** The address with a query; a list repeats its name. */
export function withQuery(
  url: string,
  query: Record<string, string | readonly string[]>,
): string {
  const address = new URL(url);
  for (const [name, values] of Object.entries(query)) {
    for (const value of [values].flat()) {
      address.searchParams.append(name, value);
    }
  }
  return address.href;
}

/** Reads a list to its end, page by page. */
export async function readPages(
  service: GoogleService,
  url: string,
  query: Record<string, string>,
): Promise<Record<string, unknown>[]> {
  const pages: Record<string, unknown>[] = [];
  let pageToken: string | undefined;
  do {
    const response = await send(
      service,
      withQuery(url, {
        ...query,
        ...(pageToken === undefined ? {} : { pageToken }),
      }),
    );
    if (!response.ok) {
      throw await refusal(service, response);
    }
    const page = await bodyOf(response);
    pages.push(page);
    pageToken =
      typeof page.nextPageToken === "string" && page.nextPageToken !== ""
        ? page.nextPageToken
        : undefined;
  } while (pageToken !== undefined);
  return pages;
}
