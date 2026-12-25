import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The checkout these tests belong to. */
export const checkout = fileURLToPath(new URL("../../../", import.meta.url));

export interface Template {
  /** Every `NAME=value` line, whether or not it is commented out. */
  values: ReadonlyMap<string, string>;
  /** Variables listed as not being settings of PAIOS. */
  passedOn: ReadonlySet<string>;
  text: string;
}

export function readTemplate(): Template {
  const text = readFileSync(join(checkout, ".env.example"), "utf8");
  const values = new Map<string, string>();
  const passedOn = new Set<string>();
  for (const line of text.split("\n")) {
    const [, name, value] = /^(?:# )?([A-Z][A-Z0-9_]*)=(.*)$/.exec(line) ?? [];
    if (name !== undefined && value !== undefined) {
      values.set(name, value);
    }
    // An indented line of nothing but names.
    if (/^# {3}[A-Z][A-Z0-9_*]+(?: [A-Z][A-Z0-9_*]+)*$/.test(line)) {
      for (const listed of line.slice(4).split(" ")) {
        passedOn.add(listed);
      }
    }
  }
  return { values, passedOn, text };
}

/** Variables that an entry of a list in the usage guide describes in words. */
export function describedInGuide(): ReadonlySet<string> {
  const guide = readFileSync(join(checkout, "HOW_TO_USE.md"), "utf8");
  const described = new Set<string>();
  for (const [, names = "", words = ""] of guide.matchAll(
    /^- ((?:`[A-Z][A-Z0-9_*]*`(?:,\s+)?)+):\s+((?:.|\n(?!- |\n|#))+)/gm,
  )) {
    if (words.trim().split(/\s+/).length >= 4) {
      for (const [, name = ""] of names.matchAll(/`([^`]+)`/g)) {
        described.add(name);
      }
    }
  }
  return described;
}

/** What real tokens of the services PAIOS signs in to look like. */
export const tokenShapes: readonly RegExp[] = [
  /\d{8,10}:[A-Za-z0-9_-]{35}/,
  /GOCSPX-[A-Za-z0-9_-]{20,}/,
  /\b1\/\/0[A-Za-z0-9_-]{30,}/,
  /sk-ant-[A-Za-z0-9_-]{20,}/,
];
