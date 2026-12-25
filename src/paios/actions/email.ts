import { ConnectorError } from "../connector-error.js";
import { Grant } from "../people/people.js";
import type { Clock } from "../scheduler/clock.js";
import { withRetry, type RetryOptions } from "../telegram/retry.js";
import type { EmailProvider, UnreadEmail } from "./email-provider.js";
import { plainLine } from "./web-links.js";

/**
 * Lists the owner's unread email (ADR-0009 §4, §8): who wrote and about what,
 * never the text of a mail. Anyone can write a mail, so what it says about
 * itself is cleaned before it is shown, and no model reads it.
 */

const maxSubjectLength = 120;
const maxSenderLength = 80;
/** How far back a request looks. */
export const emailPeriodMilliseconds = 24 * 60 * 60 * 1_000;

export const emailNotConnected =
  "No email is connected. The owner can connect it with ./paios assistant google-login.";

/** One line for each mail, and one for those that are only counted. */
export function emailLines({ total, newest }: UnreadEmail): string[] {
  const lines = newest.map(({ from, subject }) => {
    const about = plainLine(subject, maxSubjectLength) || "(no subject)";
    const sender = plainLine(from, maxSenderLength) || "unknown sender";
    return `• ${about} — ${sender}`;
  });
  const rest = total - newest.length;
  return rest > 0 ? [...lines, `…and ${rest} more.`] : lines;
}

export interface EmailReply {
  text: string;
  /** For the log, when the email could not be read. */
  failure?: string;
}

export async function handleEmail(
  grant: Grant<"email">,
  { isPrivate }: { isPrivate: boolean },
  {
    email,
    clock,
    retry,
  }: { email?: EmailProvider; clock: Clock; retry?: RetryOptions },
): Promise<EmailReply> {
  Grant.require(grant, "email");
  if (!isPrivate) {
    return {
      text: "I show email only in a private chat. Please ask me there.",
    };
  }
  if (email === undefined) {
    return { text: emailNotConnected };
  }
  const since = new Date(clock.now().getTime() - emailPeriodMilliseconds);
  try {
    const unread = await withRetry(() => email.unreadSince(since), retry);
    return {
      text:
        unread.total === 0
          ? "No unread email from the last 24 hours."
          : ["Unread email from the last 24 hours:", ...emailLines(unread)].join("\n"),
    };
  } catch (error) {
    if (!(error instanceof ConnectorError)) {
      throw error;
    }
    return {
      text: `Email could not be read: ${error.message}`,
      failure: error.message,
    };
  }
}
