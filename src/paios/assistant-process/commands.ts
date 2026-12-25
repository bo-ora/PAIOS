import { spawn } from "node:child_process";
import { closeSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { type CliContext, type CliIo, resolvedFetch } from "../cli-context.js";
import type { AssistantPart } from "../telegram/assistant.js";
import { resolveSynthesisConfig } from "../telegram/config.js";
import {
  collectTelegramDiagnostics,
  isModelPulled,
  probeLocalModels,
} from "../telegram/doctor.js";
import { assistantDataRoot, collectMachineDiagnostics } from "./checks.js";
import {
  type AssistantState,
  claimInstance,
  isAssistantRunning,
  readState,
} from "./instance.js";
import { logPath, openLog } from "./log-file.js";
import { readStartNotice } from "./start-notice.js";

/** What the owner does with the assistant in the background (ADR-0009 §12). */

const readyWithinMilliseconds = 60_000;
/** An answer in hand may take a model its full three minutes. */
const stoppedWithinMilliseconds = 200_000;
/** The state is noted at least every half minute. */
const silentAfterMilliseconds = 120_000;
const lookEveryMilliseconds = 100;

const parts: readonly {
  part: AssistantPart;
  name: string;
  well: string;
  unwell: string;
}[] = [
  { part: "bot", name: "bot", well: "connected", unwell: "not connected" },
  { part: "scheduler", name: "scheduler", well: "running", unwell: "not running" },
  { part: "store", name: "knowledge store", well: "open", unwell: "not open" },
];

function partLine(
  { part, name, well, unwell }: (typeof parts)[number],
  state: AssistantState | undefined,
): string {
  return `${name}: ${state?.[part] === true ? well : unwell}`;
}

function isWell(state: AssistantState | undefined): boolean {
  return parts.every(({ part }) => state?.[part] === true);
}

function capitalized(line: string): string {
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** The last thing a start said in words; its events are JSON. */
function lastWords(dataRoot: string, startsAt: number): string | undefined {
  return readFileSync(logPath(dataRoot))
    .subarray(startsAt)
    .toString("utf8")
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.startsWith("{"))
    .at(-1);
}

/** What the assistant said at its start about a cloud model, for the terminal. */
function startNotice(dataRoot: string, pid: number | undefined): string {
  return (
    readStartNotice(dataRoot, pid) ??
    "It is not known here which model serves the owner's private chat. Send /model there to see it.\n"
  );
}

export async function startAssistant(
  root: string,
  io: CliIo,
  context: CliContext,
  { readyWithin = readyWithinMilliseconds }: { readyWithin?: number } = {},
): Promise<number> {
  const { launch } = context;
  if (launch === undefined) {
    throw new Error("This program does not know how to start itself.");
  }
  const dataRoot = assistantDataRoot(root, context.environment);
  if (isAssistantRunning(dataRoot)) {
    io.stdout("The assistant is already running.\n");
    const notice = startNotice(dataRoot, readState(dataRoot)?.pid);
    // The owner may have chosen another model in the chat since.
    io.stdout(notice === "" ? "" : `When it started, it said:\n${notice}`);
    return 0;
  }

  const { problems } = await collectTelegramDiagnostics(
    context.environment,
    resolvedFetch(context),
    await collectMachineDiagnostics(root, context.environment),
  );
  if (problems.length > 0) {
    io.stderr(
      `The environment check failed; nothing was started.\n${problems.map((problem) => `- ${problem}\n`).join("")}`,
    );
    return 1;
  }
  io.stdout("Environment check: passed\n");

  const { file, startsAt } = openLog(dataRoot);
  const log = relative(root, logPath(dataRoot));
  const child = spawn(
    process.execPath,
    [launch.program, "assistant", "serve"],
    {
      cwd: root,
      detached: true,
      env: launch.environment,
      stdio: ["ignore", file, file],
    },
  );
  closeSync(file);
  let hasEnded = false;
  child.once("error", () => {
    hasEnded = true;
  });
  child.once("exit", () => {
    hasEnded = true;
  });
  child.unref();

  const deadline = Date.now() + readyWithin;
  let state: AssistantState | undefined;
  for (;;) {
    if (hasEnded) {
      io.stderr(
        `The assistant ended at once: ${lastWords(dataRoot, startsAt) ?? "it gave no reason."}\nIts log is ${log}.\n`,
      );
      return 1;
    }
    const noted = readState(dataRoot);
    // Another one may have left its note there.
    state = noted?.pid === child.pid ? noted : undefined;
    if (isWell(state) || Date.now() > deadline) {
      break;
    }
    await delay(lookEveryMilliseconds);
  }

  if (!isWell(state)) {
    io.stdout(
      [
        ...parts.map((part) => partLine(part, state)),
        `The assistant is started but not ready. It keeps trying; './paios assistant status' tells how it is, and its log is ${log}.`,
        "",
      ].join("\n"),
    );
    io.stdout(startNotice(dataRoot, child.pid));
    return 1;
  }
  // In the order in which they depend on one another.
  const [store = "", ...others] = [...parts]
    .reverse()
    .map((part) => capitalized(partLine(part, state)));
  io.stdout(
    [store, "Local model service: reachable", ...others, "ready", ""].join("\n"),
  );
  io.stdout(startNotice(dataRoot, child.pid));
  return 0;
}

export async function stopAssistant(
  root: string,
  io: CliIo,
  context: CliContext,
  { stoppedWithin = stoppedWithinMilliseconds }: { stoppedWithin?: number } = {},
): Promise<number> {
  const dataRoot = assistantDataRoot(root, context.environment);
  if (!isAssistantRunning(dataRoot)) {
    io.stdout("The assistant is not running.\n");
    return 0;
  }
  io.stdout("Stopping after the work in hand.\n");
  const deadline = Date.now() + stoppedWithin;
  let isAsked = false;
  while (isAssistantRunning(dataRoot)) {
    // While the lock is held, the note is that of its holder.
    const pid = isAsked ? undefined : readState(dataRoot)?.pid;
    if (pid !== undefined) {
      isAsked = true;
      try {
        process.kill(pid, "SIGTERM");
      } catch (error) {
        // It may just have ended by itself.
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
          throw error;
        }
      }
    }
    if (Date.now() > deadline) {
      io.stderr(
        "The assistant is still finishing its work. Run this again to end it at once; what is left is done at the next start.\n",
      );
      return 1;
    }
    await delay(lookEveryMilliseconds);
  }
  // One that was ended at once leaves its note, which would look like a crash.
  claimInstance(dataRoot)?.release();
  io.stdout("The assistant is stopped.\n");
  return 0;
}

export async function reportAssistantStatus(
  root: string,
  io: CliIo,
  context: CliContext,
): Promise<number> {
  const dataRoot = assistantDataRoot(root, context.environment);
  const log = relative(root, logPath(dataRoot));
  const isRunning = isAssistantRunning(dataRoot);
  const state = readState(dataRoot);
  if (!isRunning) {
    io.stdout("assistant: not running\n");
    if (state !== undefined) {
      io.stdout(
        `It ended without being stopped, after ${state.seenAt}. Its log is ${log}.\n`,
      );
    }
    return 1;
  }

  const synthesis = resolveSynthesisConfig(context.environment);
  const models = await probeLocalModels(
    synthesis.ollamaHost,
    resolvedFetch(context),
  );
  const isSilent =
    state === undefined ||
    Date.now() - Date.parse(state.seenAt) > silentAfterMilliseconds;
  const hasModel = isModelPulled(models, synthesis.model);
  io.stdout(
    [
      isSilent
        ? `assistant: not responding${state === undefined ? "" : ` since ${state.seenAt}`}; its log is ${log}`
        : `assistant: running since ${state.startedAt}`,
      ...parts.map((part) => partLine(part, state)),
      `local model service: ${models === undefined ? "unreachable" : "reachable"}`,
      ...(models === undefined || hasModel
        ? []
        : [`local model ${synthesis.model}: not pulled`]),
      "",
    ].join("\n"),
  );
  return !isSilent && isWell(state) && hasModel ? 0 : 1;
}
