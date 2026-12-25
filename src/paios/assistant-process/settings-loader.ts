import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { Environment } from "../settings.js";

/** Where the settings and secrets of this checkout are, from its root. */
export const settingsFile = join(".local", "secrets.env");

export class SettingsFileError extends Error {}

const assignment = /^(?:export\s+)?([A-Za-z_]\w*)=(.*)$/;
const comment = String.raw`(?:\s+#.*)?$`;
const singleQuoted = new RegExp(`^'([^']*)'${comment}`);
/** A dollar sign or a backquote would make a shell put something else there. */
const doubleQuoted = new RegExp(
  String.raw`^"((?:[^"\\$${"`"}]|\\["\\$${"`"}])*)"` + comment,
);
const plain = new RegExp(String.raw`^([^\s'"\\$${"`"};&|<>()]*)${comment}`);

function valueOf(written: string, home: string): string | undefined {
  const quoted = singleQuoted.exec(written)?.[1];
  if (quoted !== undefined) {
    return quoted;
  }
  const escaped = doubleQuoted.exec(written)?.[1];
  if (escaped !== undefined) {
    return escaped.replace(/\\(.)/g, "$1");
  }
  return plain.exec(written)?.[1]?.replace(/^~(?=\/|$)/, home);
}

/**
 * Reads `NAME=value` lines as a shell that loads the file would, without
 * running anything. A line that a shell would read in another way is refused,
 * by its number: the line may hold a secret.
 */
export function parseSettings(
  text: string,
  home = homedir(),
): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const [index, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    const [, name, written = ""] = assignment.exec(line) ?? [];
    const value = valueOf(written, home);
    if (name === undefined || value === undefined) {
      throw new SettingsFileError(
        `${settingsFile}, line ${index + 1}, is not NAME=value. Put a value with spaces or special characters in single quotes.`,
      );
    }
    settings[name] = value;
  }
  return settings;
}

/**
 * The environment with the settings file laid over it. The file wins, as when a
 * shell loads it: a terminal opened earlier may still hold older values.
 */
export function withSettingsFile(
  path: string,
  environment: Environment,
): Record<string, string | undefined> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { ...environment };
    }
    throw new SettingsFileError(`${settingsFile} cannot be read.`);
  }
  return { ...environment, ...parseSettings(text) };
}
