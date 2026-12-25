import {
  maxListedEmails,
  type EmailMessage,
  type EmailProvider,
} from "../actions/email-provider.js";
import type { FetchLike } from "../http-fetch.js";
import { bodyOf, type GoogleAuth } from "./auth.js";
import {
  readPages,
  refusal,
  send,
  unusable,
  withQuery,
  type GoogleService,
} from "./request.js";

/**
 * The owner's Gmail inbox. Only the sender, the subject, and the time of a mail
 * are asked for.
 * https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages
 */

const messagesUrl =
  "https://gmail.googleapis.com/gmail/v1/users/me/messages";

interface Listed {
  messages?: unknown;
  resultSizeEstimate?: unknown;
}

function idsIn({ messages, resultSizeEstimate }: Listed): string[] {
  // Google leaves the list out when it found nothing, but not the estimate.
  if (messages === undefined && typeof resultSizeEstimate === "number") {
    return [];
  }
  if (!Array.isArray(messages)) {
    throw unusable;
  }
  return messages.map((message: { id?: unknown } | null) => {
    if (typeof message?.id !== "string" || message.id === "") {
      throw unusable;
    }
    return message.id;
  });
}

function toMessage({ internalDate, payload }: Record<string, unknown>): EmailMessage {
  const receivedAt = Number(internalDate);
  const { headers } = (payload ?? {}) as { headers?: unknown };
  if (typeof internalDate !== "string" || !Number.isFinite(receivedAt)) {
    throw unusable;
  }
  const lines = (Array.isArray(headers) ? headers : []) as {
    name?: unknown;
    value?: unknown;
  }[];
  const header = (wanted: string): string => {
    const value = lines.find(
      ({ name }) => String(name).toLowerCase() === wanted,
    )?.value;
    return typeof value === "string" ? value : "";
  };
  return {
    from: header("from"),
    subject: header("subject"),
    receivedAt: new Date(receivedAt).toISOString(),
  };
}

export function createGmail(given: {
  auth: GoogleAuth;
  fetch: FetchLike;
}): EmailProvider {
  const service: GoogleService = { ...given, name: "Gmail" };

  /** Undefined for a mail that was deleted in the meantime. */
  async function read(id: string): Promise<EmailMessage | undefined> {
    const response = await send(
      service,
      withQuery(`${messagesUrl}/${encodeURIComponent(id)}`, {
        format: "metadata",
        metadataHeaders: ["From", "Subject"],
      }),
    );
    if (response.status === 404) {
      return undefined;
    }
    if (!response.ok) {
      throw await refusal(service, response);
    }
    return toMessage(await bodyOf(response));
  }

  return {
    async unreadSince(since) {
      const seconds = Math.floor(since.getTime() / 1_000);
      const pages = await readPages(service, messagesUrl, {
        // A date here would mean midnight in California.
        q: `in:inbox is:unread after:${String(seconds)}`,
        maxResults: "500",
      });
      // Gmail lists the newest first.
      const ids = pages.flatMap(idsIn);
      const answers = await Promise.all(ids.slice(0, maxListedEmails).map(read));
      const newest = answers
        .filter((message) => message !== undefined)
        .sort((one, other) => other.receivedAt.localeCompare(one.receivedAt));
      return { total: ids.length - (answers.length - newest.length), newest };
    },
  };
}
