import { closeSync, fsyncSync, openSync } from "node:fs";

/** Waits until the contents of a file are on the disk. */
export function syncFile(path: string): void {
  const descriptor = openSync(path, "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

/** Makes new and renamed names durable, where the file system can. */
export function syncDirectory(path: string): void {
  try {
    syncFile(path);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String(error.code)
        : "";
    if (
      !["EACCES", "EBADF", "EINVAL", "EISDIR", "ENOTSUP", "EPERM"].includes(
        code,
      )
    ) {
      throw error;
    }
  }
}
