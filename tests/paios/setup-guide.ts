import { readFileSync } from "node:fs";
import { join } from "node:path";

import { checkout } from "./settings-documents.js";

export type GuideSystem = "macOS" | "Linux";

/** Commands to type, and what the guide says they print at the end. */
export interface GuideCommands {
  commands: string;
  prints: string | undefined;
}

export interface GuideStep {
  number: number;
  title: string;
  parts: readonly GuideCommands[];
  /** Settings the step has the reader fill in. */
  fills: readonly string[];
}

function section(text: string, title: string): string {
  const [, body] = text.split(`\n## ${title}\n`);
  if (body === undefined) {
    throw new Error(`The guide has no "${title}".`);
  }
  return body.split("\n## ")[0] ?? "";
}

function commandsIn(text: string): GuideCommands[] {
  const parts: GuideCommands[] = [];
  for (const [, language, body = ""] of text.matchAll(
    /^```(\w*)\n([\s\S]*?)^```$/gm,
  )) {
    const last = parts.at(-1);
    if (language === "bash") {
      parts.push({ commands: body, prints: undefined });
    } else if (language === "text" && last !== undefined) {
      last.prints = body.trimEnd();
    } else {
      throw new Error(`The guide has a block of no known kind: ${body}`);
    }
  }
  return parts;
}

/** What a reader on one system reads of a step. */
function forSystem(text: string, system: GuideSystem): string {
  const [common = "", ...variants] = text.split(/^#### On /m);
  return [
    common,
    ...variants.filter((variant) => /^(\w+)/.exec(variant)?.[1] === system
      || variant.startsWith("both\n")),
  ].join("\n");
}

const readGuide = (): string =>
  readFileSync(join(checkout, "HOW_TO_USE.md"), "utf8");

/** The numbered steps of the setup, in the order of the guide. */
export function setupSteps(system: GuideSystem): GuideStep[] {
  const [, ...chapters] = section(readGuide(), "Set up a new machine").split(
    /^### (?=\d+\. )/m,
  );
  return chapters.map((chapter) => {
    // A chapter without a number ends the step before it.
    const step = chapter.split(/^### /m)[0] ?? "";
    const [, number, title = ""] = /^(\d+)\. (.+)$/m.exec(step) ?? [];
    const text = forSystem(step, system);
    return {
      number: Number(number),
      title,
      parts: commandsIn(text),
      fills: [...text.matchAll(/^- `([A-Z][A-Z0-9_]*)`:/gm)].map(
        ([, name = ""]) => name,
      ),
    };
  });
}

/** What moving asks for on the old machine, and before step 6 on the new one. */
export function movingCommands(): { old: string; new: string } {
  const [first, second, ...more] = commandsIn(
    section(readGuide(), "Move to another machine"),
  );
  if (first === undefined || second === undefined || more.length > 0) {
    throw new Error("Moving takes one block on each machine.");
  }
  return { old: first.commands, new: second.commands };
}
