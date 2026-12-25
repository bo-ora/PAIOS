import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { join } from "node:path";

/** Every path Git tracks and that is there, links included, from the root on. */
export function trackedPaths(root: string): string[] {
  return execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter(
      (path) =>
        path !== "" &&
        lstatSync(join(root, path), { throwIfNoEntry: false }) !== undefined,
    );
}
