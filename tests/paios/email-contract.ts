import * as assert from "node:assert/strict";

import {
  maxListedEmails,
  type EmailMessage,
  type EmailProvider,
  type UnreadEmail,
} from "../../src/paios/actions/email-provider.js";
import { ConnectorError } from "../../src/paios/connector-error.js";

/** An inbox in memory. */
export class FakeEmail implements EmailProvider {
  readonly unread: EmailMessage[] = [];
  isReachable = true;
  /** Failures of the next calls. */
  readonly failures: Error[] = [];
  /** The time each call asked for. */
  readonly calls: string[] = [];

  async unreadSince(since: Date): Promise<UnreadEmail> {
    this.calls.push(since.toISOString());
    await Promise.resolve();
    if (!this.isReachable) {
      throw new ConnectorError("The email cannot be reached.", { retryable: true });
    }
    const failure = this.failures.shift();
    if (failure !== undefined) {
      throw failure;
    }
    const found = this.unread
      .filter(({ receivedAt }) => Date.parse(receivedAt) >= since.getTime())
      .sort((one, other) => other.receivedAt.localeCompare(one.receivedAt));
    return { total: found.length, newest: found.slice(0, maxListedEmails) };
  }
}

/** An inbox under test, and a way to it past the provider. */
export interface EmailBench {
  email: EmailProvider;
  receive: (message: EmailMessage, state?: "read" | "archived") => void;
  disconnect: () => void;
}

const school: EmailMessage = {
  from: "School <office@school.example>",
  subject: "Trip on Friday",
  receivedAt: "2027-01-12T05:00:00.000Z",
};
const since = new Date("2027-01-11T05:30:00.000Z");

/** What every inbox must do. */
export const emailContract: {
  claim: string;
  check: (bench: EmailBench) => Promise<void>;
}[] = [
  {
    claim: "gives the unread mail of the inbox since a time, the newest first",
    check: async ({ email, receive }) => {
      const bank = { ...school, subject: "Statement", receivedAt: "2027-01-11T06:00:00.000Z" };
      receive({ ...school, subject: "Too old", receivedAt: "2027-01-11T05:29:59.000Z" });
      receive(bank);
      receive(school);
      receive({ ...school, subject: "Seen" }, "read");
      receive({ ...school, subject: "Put away" }, "archived");
      assert.deepEqual(await email.unreadSince(since), { total: 2, newest: [school, bank] });
    },
  },
  {
    claim: "counts all of them and gives only the newest",
    check: async ({ email, receive }) => {
      for (let minute = 10; minute < 10 + maxListedEmails + 2; minute += 1) {
        receive({
          ...school,
          subject: `Mail ${String(minute)}`,
          receivedAt: `2027-01-12T05:${String(minute)}:00.000Z`,
        });
      }
      const { total, newest } = await email.unreadSince(since);
      assert.equal(total, maxListedEmails + 2);
      assert.equal(newest.length, maxListedEmails);
      assert.equal(newest[0]?.subject, `Mail ${String(maxListedEmails + 11)}`);
    },
  },
  {
    claim: "tells an inbox without new mail from one that cannot be read",
    check: async ({ email, disconnect }) => {
      assert.deepEqual(await email.unreadSince(since), { total: 0, newest: [] });
      disconnect();
      await assert.rejects(
        email.unreadSince(since),
        (error) => error instanceof ConnectorError && error.retryable,
      );
    },
  },
];
