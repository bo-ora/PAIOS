import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { syncDirectory, syncFile } from "./durable-files.js";

/**
 * Sets one name in a file of `NAME=value` lines that a shell loads, and keeps
 * the other lines. The file is replaced as a whole and only its owner can read
 * it. The value never appears in an error.
 */
export function storeSetting(path: string, name: string, value: string): void {
  // The shell runs this file, so nothing that could end the quotes gets in.
  if (!/^[\w.~/+=-]+$/.test(value)) {
    throw new Error(`The value of ${name} has characters that cannot be stored.`);
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const target = existsSync(path) ? realpathSync(path) : path;
  const before = existsSync(target) ? readFileSync(target, "utf8") : "";
  const kept = before
    .split("\n")
    .filter((line) => !new RegExp(`^\\s*(?:export\\s+)?${name}=`).test(line))
    .join("\n");
  const separator = kept === "" || kept.endsWith("\n") ? "" : "\n";

  const folder = dirname(target);
  const temporary = mkdtempSync(join(folder, ".settings-"));
  try {
    const draft = join(temporary, "draft");
    writeFileSync(draft, `${kept}${separator}${name}='${value}'\n`, {
      mode: 0o600,
    });
    syncFile(draft);
    renameSync(draft, target);
    syncDirectory(folder);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
