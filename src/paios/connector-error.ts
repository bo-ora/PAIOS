/**
 * Failures of a service outside this machine that holds a person's data, such
 * as a calendar. The messages are fixed words: they go to the log and into the
 * chat, so they never repeat what the service or a person wrote.
 */
export class ConnectorError extends Error {
  /** False when the same call will fail again. */
  readonly retryable: boolean;
  /** The service may have done what was asked, although no answer says so. */
  readonly mayHaveHappened: boolean;

  constructor(
    message: string,
    details: { retryable: boolean; mayHaveHappened?: boolean },
  ) {
    super(message);
    this.retryable = details.retryable;
    this.mayHaveHappened = details.mayHaveHappened ?? false;
  }
}
