import { ConnectorError } from "../connector-error.js";
import {
  isStorageFailure,
  storageFailureReason,
} from "../knowledge/storage-failure.js";
import { TranscriptionInterruptedError } from "../knowledge/transcription.js";
import { ModelError } from "../synthesis/model-error.js";
import { DeliveryError } from "./messaging.js";

const maxPauseSeconds = 60;
const maxAttempts = 5;

export type Sleep = (
  milliseconds: number,
  signal?: AbortSignal,
) => Promise<void>;

export interface RetryOptions {
  sleep?: Sleep | undefined;
  signal?: AbortSignal | undefined;
}

/** Waits, or returns at once when the signal says to stop. */
export const pause: Sleep = (milliseconds, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal?.addEventListener("abort", finish);
  });

/** The pause after the given failure in a row, counted from one. */
export function backoffSeconds(failures: number): number {
  return Math.min(2 ** (failures - 1), maxPauseSeconds);
}

/** Only a refusal by the service is final; a lost connection comes back. */
export function isRetryable(error: unknown): boolean {
  return error instanceof DeliveryError || error instanceof ConnectorError
    ? error.retryable
    : true;
}

/** A file could not be fetched yet; `cause` says why. A later try may do it. */
export class FileUnreachableError extends Error {
  override readonly name = "FileUnreachableError";

  constructor(cause: unknown) {
    super("The file could not be fetched.", { cause });
  }
}

/** Whether work failed for a reason that lies outside of it and passes. */
export function isPassing(error: unknown): boolean {
  return (
    isStorageFailure(error) ||
    error instanceof TranscriptionInterruptedError ||
    error instanceof FileUnreachableError
  );
}

/** Names a failure for the log. A message of unknown origin could quote a chat. */
export function failureReason(error: unknown): string {
  if (isStorageFailure(error)) {
    return storageFailureReason(error);
  }
  if (error instanceof FileUnreachableError) {
    return failureReason(error.cause);
  }
  if (
    error instanceof DeliveryError ||
    error instanceof ModelError ||
    error instanceof ConnectorError
  ) {
    return error.message;
  }
  return error instanceof Error ? error.name : "unknown";
}

/** As long as the provider asks for, else growing with every failure. */
export function pauseAfter(error: unknown, failures: number): number {
  const asked =
    error instanceof DeliveryError ? error.retryAfterSeconds : undefined;
  return (asked ?? backoffSeconds(failures)) * 1_000;
}

/** Repeats a call to the provider while it may still succeed. */
export async function withRetry<T>(
  operation: () => Promise<T>,
  { sleep = pause, signal }: RetryOptions = {},
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!isRetryable(error) || attempt === maxAttempts) {
        throw error;
      }
      await sleep(pauseAfter(error, attempt), signal);
      if (signal?.aborted === true) {
        throw error;
      }
    }
  }
}
