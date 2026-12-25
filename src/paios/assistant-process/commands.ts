import { spawn } from "node:child_process";
import { closeSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { type CliContext, type CliIo, resolvedFetch } from "../cli-context.js";
import {
  isStorageFailure,
  storageFailureReason,
} from "../knowledge/storage-failure.js";
import { setting } from "../settings.js";
import type { AssistantPart } from "../telegram/assistant.js";
import { createChatRegistry } from "../telegram/chat-registry.js";
import { resolveSynthesisConfig } from "../telegram/config.js";
import {
  collectTelegramDiagnostics,
  isModelPulled,
  probeLocalModels,
} from "../telegram/doctor.js";
import { isTelegramGroup } from "../telegram/telegram-provider.js";
import { lastTourStep, shownTourSteps } from "../tour/steps.js";
import { chooseTourChat, createTourStore } from "../tour/tours.js";
import { assistantDataRoot, collectMachineDiagnostics } from "./checks.js";
import {
  type AssistantState,
  claimInstance,
  isAssistantRunning,
  readState,
} from "./instance.js";
import { logPath, openLog } from "./log-file.js";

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

/** What the owner is to know of a cloud model; nothing when none is used. */
function modelNoticeOf(state: AssistantState | undefined): string {
  return (
    state?.modelNotice ??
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
    io.stdout(modelNoticeOf(readState(dataRoot)));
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
    io.stdout(modelNoticeOf(state));
    return 1;
  }
  // In the order in which they depend on one another.
  const [store = "", ...others] = [...parts]
    .reverse()
    .map((part) => capitalized(partLine(part, state)));
  io.stdout(
    [store, "Local model service: reachable", ...others, "ready", ""].join("\n"),
  );
  io.stdout(modelNoticeOf(state));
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

/** The running assistant looks for a step to post this often. */
const tourArrivesWithin = "within about 10 seconds";

/** A store that is busy or away is said in words; the owner tries again. */
function withStore(io: CliIo, use: () => number): number {
  try {
    return use();
  } catch (error) {
    if (!isStorageFailure(error)) {
      throw error;
    }
    io.stderr(
      `The knowledge store cannot be used now: ${storageFailureReason(error)}. Nothing was changed; run this again.\n`,
    );
    return 1;
  }
}

/**
 * Starts the guided tour in the group the owner put the bot in last. It only
 * writes the tour down: the running assistant posts the first step, so without
 * one nothing would follow and nothing is started.
 */
export function startTour(
  root: string,
  io: CliIo,
  context: CliContext,
): Promise<number> {
  const dataRoot = assistantDataRoot(root, context.environment);
  if (!isAssistantRunning(dataRoot)) {
    io.stderr(
      "The assistant is not running, so nobody would post the tour. Run './paios assistant start', then this again.\n",
    );
    return Promise.resolve(1);
  }
  if ((context.environment[setting.telegramOwner]?.trim() ?? "") === "") {
    io.stderr(
      `${setting.telegramOwner} is not set, and the tour is for the owner alone. Set it in the settings file, restart the assistant, then run this again.\n`,
    );
    return Promise.resolve(1);
  }
  return Promise.resolve(
    withStore(io, () => {
      const chat = chooseTourChat(
        createChatRegistry(dataRoot).list(),
        isTelegramGroup,
      );
      if (chat === undefined) {
        io.stderr(
          `There is no group to hold the tour in. Add the bot to a group yourself, or mention it there once, then run this again. A group that is only listed in ${setting.telegramAllowlist} does not count.\n`,
        );
        return 1;
      }
      const { outcome, tour } = createTourStore(dataRoot).start(chat);
      // Past the last shown step only the closing message is left to come.
      const reposted =
        tour.step >= lastTourStep
          ? `A tour is already running in the chat ${chat.chatId}, and all its steps are done. Its closing message arrives there ${tourArrivesWithin}, and the tour ends with it.`
          : `A tour is already running in the chat ${chat.chatId}, at step ${String(tour.step)} of ${String(shownTourSteps)}. That step arrives there again ${tourArrivesWithin}.`;
      const said = {
        started: `The tour is started in the chat ${chat.chatId}. Its first step arrives there ${tourArrivesWithin}.`,
        reposted,
        moved: `The tour is moved to the chat ${chat.chatId} and begins anew. Its first step arrives there ${tourArrivesWithin}.`,
      }[outcome];
      io.stdout(
        `${said}\nTo end it: ./paios assistant demo stop, or /demo stop in a chat with the bot.\n`,
      );
      return 0;
    }),
  );
}

/** Ends the guided tour, whether or not the assistant is running. */
export function stopTour(
  root: string,
  io: CliIo,
  context: CliContext,
): Promise<number> {
  const dataRoot = assistantDataRoot(root, context.environment);
  return Promise.resolve(
    withStore(io, () => {
      io.stdout(
        createTourStore(dataRoot).end()
          ? "The tour is ended. The bot is a silent observer again.\n"
          : "No tour is running.\n",
      );
      return 0;
    }),
  );
}
