/**
 * SQLite result codes that speak of the store, not of what was written to it:
 * busy, locked, no memory, read-only, input/output, corrupt, full, cannot
 * open, protocol, not a database.
 */
const storeCodes = new Set([5, 6, 7, 8, 10, 11, 13, 14, 15, 26]);

const fileCodes = new Set([
  "EACCES",
  "EBUSY",
  "EDQUOT",
  "EIO",
  "EMFILE",
  "ENFILE",
  "ENOSPC",
  "EPERM",
  "EROFS",
]);

interface CodedError extends Error {
  code?: unknown;
  errcode?: unknown;
  errstr?: unknown;
}

/** Whether the same write may succeed once the store is available again. */
export function isStorageFailure(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  const { code, errcode } = error as CodedError;
  return code === "ERR_SQLITE_ERROR"
    ? // The low byte is the primary code of an extended one.
      typeof errcode === "number" && storeCodes.has(errcode & 0xff)
    : typeof code === "string" && fileCodes.has(code);
}

/** Names the failure for the log, without paths or stored text. */
export function storageFailureReason(error: unknown): string {
  const { code, errstr } = error as CodedError;
  return typeof errstr === "string" ? errstr : String(code);
}
