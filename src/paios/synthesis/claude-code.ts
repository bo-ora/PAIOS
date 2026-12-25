import { passedOn } from "../settings.js";
import { cliInput, isObject, readEvents } from "./cli-prompt.js";
import { ModelError, ModelLimitError, PaidCreditsError } from "./model-error.js";
import {
  inScratchFolder,
  type ModelRunner,
} from "./subprocess.js";

export interface ClaudeCodeQuestion {
  model: string;
  /** Fixed text; it is visible to every process of this machine. */
  systemPrompt: string;
  /** Everything that changes, and every word of a person. */
  input: object;
  /** The only tool the model gets; none by default. */
  tool?: "WebSearch";
}

export interface ClaudeCodeAnswer {
  text: string;
  /** Everything the run reported, uses of the tool included. */
  events: Record<string, unknown>[];
}

/** Rejects with a `ModelError`. */
export type ClaudeCode = (question: ClaudeCodeQuestion) => Promise<ClaudeCodeAnswer>;

/** Each checked against `claude --help` and the requests of version 2.1.358. */
function claudeArguments(question: ClaudeCodeQuestion): string[] {
  const { model, systemPrompt, tool } = question;
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--tools",
    tool ?? "",
    // Without it the tool is on offer, but each use of it is denied.
    ...(tool === undefined ? [] : ["--allowedTools", tool]),
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--no-session-persistence",
    "--safe-mode",
    "--disable-slash-commands",
    "--permission-prompts",
    "none",
    "--model",
    model,
    "--system-prompt",
    systemPrompt,
  ];
}

const switches = {
  // Without it `@path` in the input is replaced by the content of that file.
  CLAUDE_CODE_DISABLE_ATTACHMENTS: "1",
  // These may be billed as paid credits.
  CLAUDE_CODE_DISABLE_FAST_MODE: "1",
  CLAUDE_CODE_DISABLE_1M_CONTEXT: "1",
  CLAUDE_CODE_DISABLE_ADVISOR_TOOL: "1",
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
};

/**
 * How full a usage window may get. An account with extra usage turned on goes
 * on into paid credits without asking, so the last part stays unused.
 */
const fullWindow = 0.9;

const limitText = /hit your [a-z0-9 -]*limit|usage limit reached/i;

/** When the windows that are full or nearly so are all open again. */
function reopensAt(info: Record<string, unknown>): number | undefined {
  const windows = isObject(info.unifiedWindows)
    ? Object.values(info.unifiedWindows).filter(isObject)
    : [];
  const full = windows.filter(
    ({ utilization, status }) =>
      status === "rejected" ||
      (typeof utilization === "number" && utilization >= fullWindow),
  );
  if (info.status === "rejected") {
    full.push(info);
  }
  return full.length === 0
    ? undefined
    : Math.max(
        ...full.map(({ resetsAt }) =>
          typeof resetsAt === "number" ? resetsAt * 1_000 : Infinity,
        ),
      );
}

/** The names of the tools that the model used in the run. */
function usedTools(events: Record<string, unknown>[]): unknown[] {
  return events
    .filter(({ type }) => type === "assistant")
    .flatMap(({ message }) =>
      isObject(message) && Array.isArray(message.content)
        ? (message.content as unknown[])
        : [],
    )
    .filter(isObject)
    .filter(({ type }) => type === "tool_use")
    .map(({ name }) => name);
}

/** Whether the run could use nothing but its input and the given tool. */
function hadOnly(
  tool: string | undefined,
  events: Record<string, unknown>[],
): boolean {
  const starts = events.filter(({ subtype }) => subtype === "init");
  const isExactly = (list: unknown, expected: string[]): boolean =>
    Array.isArray(list) &&
    list.length === expected.length &&
    expected.every((name) => list.includes(name));
  return (
    starts.length > 0 &&
    starts.every(
      ({ tools, mcp_servers }) =>
        isExactly(tools, tool === undefined ? [] : [tool]) &&
        isExactly(mcp_servers, []),
    ) &&
    usedTools(events).every((name) => name === tool)
  );
}

/**
 * Runs the owner's Claude Code on their subscription (ADR-0009 §6). Keep one
 * instance for everything that uses it: it remembers how much of the
 * subscription is left.
 */
export function createClaudeCode(options: {
  environment: Readonly<Record<string, string | undefined>>;
  run: ModelRunner;
}): ClaudeCode {
  const env = { ...passedOn(options.environment), ...switches };
  let hasSpentCredits = false;
  let closedUntil = 0;

  function limitReached(): ModelLimitError {
    return Number.isFinite(closedUntil) && closedUntil > Date.now()
      ? new ModelLimitError(new Date(closedUntil))
      : new ModelLimitError();
  }

  /** Keeps what the run tells about the subscription, for the next one. */
  function watchUsage(events: Record<string, unknown>[]): void {
    for (const { rate_limit_info: info, usage } of events) {
      if (isObject(info)) {
        hasSpentCredits ||= info.isUsingOverage === true;
        closedUntil = Math.max(closedUntil, reopensAt(info) ?? 0);
      }
      hasSpentCredits ||=
        isObject(usage) && (usage.fallback_credit ?? null) !== null;
    }
  }

  return async (question) => {
    if (hasSpentCredits) {
      throw new PaidCreditsError();
    }
    if (closedUntil > Date.now()) {
      throw limitReached();
    }
    const { status, stdout } = await inScratchFolder(({ work }) =>
      options.run({
        command: "claude",
        args: claudeArguments(question),
        input: cliInput(question.input),
        env,
        cwd: work,
      }),
    );
    const events = readEvents(stdout);
    watchUsage(events);
    const result = events.filter(({ type }) => type === "result").at(-1);
    if (
      status !== 0 ||
      result?.is_error !== false ||
      typeof result.result !== "string"
    ) {
      const isLimit =
        events.some(
          ({ rate_limit_info: info }) =>
            isObject(info) && info.status === "rejected",
        ) ||
        (typeof result?.result === "string" && limitText.test(result.result));
      if (isLimit) {
        throw limitReached();
      }
      const code = result?.api_error_status;
      throw new ModelError(
        typeof code === "number"
          ? `Claude Code failed: the service returned status ${code}.`
          : `Claude Code failed with exit status ${status ?? "none"}.`,
      );
    }
    if (!hadOnly(question.tool, events)) {
      throw new ModelError(
        question.tool === undefined
          ? "Claude Code did not confirm that its tools are off."
          : `Claude Code did not confirm that ${question.tool} is its only tool.`,
      );
    }
    return { text: result.result, events };
  };
}
