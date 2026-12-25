/** The email boundary (ADR-0009 §8), read-only: no provider name crosses it. */
export interface EmailMessage {
  /** The sender as the mail gives it, such as `School <office@school.example>`. */
  from: string;
  /** Empty when the mail has none. */
  subject: string;
  receivedAt: string;
}

/** More are counted and not read. */
export const maxListedEmails = 10;

export interface UnreadEmail {
  total: number;
  /** At most `maxListedEmails`, the newest first. */
  newest: EmailMessage[];
}

export interface EmailProvider {
  /**
   * The unread mail that came into the inbox since then. The text of a mail is
   * never read. A known failure rejects with `ConnectorError`.
   */
  unreadSince(since: Date): Promise<UnreadEmail>;
}
