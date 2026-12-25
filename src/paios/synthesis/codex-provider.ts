import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { passedOn, systemVariable } from "../settings.js";
import {
  cliInput,
  cliSystemPrompt,
  isObject,
  readEvents,
  withoutFence,
} from "./cli-prompt.js";
import { hasOnlyHarmlessTools } from "./codex-tools.js";
import { ModelError, ModelLimitError } from "./model-error.js";
import { createSynthesisProvider } from "./operations.js";
import type { AnswerSynthesisProvider } from "./provider.js";
import {
  inScratchFolder,
  type ModelRunner,
  type ModelRunResult,
} from "./subprocess.js";

const disabledFeatures = [
  "shell_tool",
  "unified_exec",
  "apps",
  "browser_use",
  "browser_use_external",
  "browser_use_full_cdp_access",
  "code_mode_host",
  "computer_use",
  "goals",
  "hooks",
  "image_generation",
  "in_app_browser",
  "multi_agent",
  "plugins",
  "remote_plugin",
  "shell_snapshot",
  "skill_search",
  "skill_mcp_dependency_install",
  "tool_suggest",
  "workspace_dependencies",
  "fast_mode",
];

/** Without an execution server Codex offers no tool that edits or reads files. */
const switches = { CODEX_EXEC_SERVER_URL: "none" };

/**
 * Each checked against `codex exec --help`, `codex features list`, and the
 * requests of version 0.146.0; `--strict-config` refuses an unknown setting.
 */
function codexArguments(
  model: string,
  instructionsFile: string,
  origin?: string,
): string[] {
  const settings = {
    web_search: "disabled",
    model_instructions_file: instructionsFile,
    "skills.include_instructions": false,
    "orchestrator.skills.enabled": false,
    include_environment_context: false,
    include_permissions_instructions: false,
    project_doc_max_bytes: 0,
    "analytics.enabled": false,
    ...(origin === undefined
      ? {}
      : {
          openai_base_url: `${origin}/v1`,
          chatgpt_base_url: `${origin}/backend-api`,
        }),
  };
  return [
    "exec",
    ...disabledFeatures.flatMap((name) => ["--disable", name]),
    "-m",
    model,
    ...Object.entries(settings).flatMap(([name, value]) => [
      "-c",
      `${name}=${JSON.stringify(value)}`,
    ]),
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
    "--skip-git-repo-check",
    "-s",
    "read-only",
    "--json",
    "--color",
    "never",
    "--strict-config",
    "-",
  ];
}

/** A sign-in that opens nothing: Codex sends no request without one. */
function madeUpSignIn(): string {
  const encode = (value: unknown): string =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = [
    encode({ alg: "none", typ: "JWT" }),
    encode({
      email: "check@example.invalid",
      exp: Math.floor(Date.now() / 1_000) + 86_400,
      "https://api.openai.com/auth": {
        chatgpt_plan_type: "plus",
        chatgpt_account_id: "check",
        chatgpt_user_id: "check",
      },
    }),
    "x",
  ].join(".");
  return JSON.stringify({
    auth_mode: "chatgpt",
    OPENAI_API_KEY: null,
    tokens: {
      id_token: token,
      access_token: token,
      refresh_token: "check",
      account_id: "check",
    },
    last_refresh: new Date().toISOString(),
  });
}

const limitText = /hit your usage limit|usage limit reached/i;

/** Codex tells the time in words, by the clock of this machine. */
function resetTime(message: string, now: Date): Date | undefined {
  const [, date, year, time] =
    /try again at (?:([A-Z][a-z]{2} \d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}:\d{2} [AP]M)/.exec(
      message,
    ) ?? [];
  if (time === undefined) {
    return undefined;
  }
  const at = new Date(
    date === undefined
      ? `${now.toDateString()} ${time}`
      : `${date}, ${year} ${time}`,
  );
  if (Number.isNaN(at.getTime())) {
    return undefined;
  }
  if (date === undefined && at < now) {
    at.setDate(at.getDate() + 1);
  }
  return at;
}

const expectedItems = new Set(["agent_message", "reasoning", "error", "todo_list"]);

function readAnswer({ status, stdout }: ModelRunResult, now: Date): string {
  const events = readEvents(stdout);
  const items = events.map(({ item }) => item).filter(isObject);
  if (!items.every(({ type }) => expectedItems.has(String(type)))) {
    throw new ModelError("Codex did something other than answer.");
  }
  const isComplete = events.some(({ type }) => type === "turn.completed");
  if (status !== 0 || !isComplete) {
    const messages = events.map(({ message, error }) =>
      String(isObject(error) ? error.message : message),
    );
    const limit = messages.find((message) => limitText.test(message));
    throw limit === undefined
      ? new ModelError(`Codex failed with exit status ${status ?? "none"}.`)
      : new ModelLimitError(resetTime(limit, now));
  }
  const text = items
    .filter(({ type }) => type === "agent_message")
    .at(-1)?.text;
  return typeof text === "string" ? text : "";
}

/**
 * Answers through the owner's Codex subscription (ADR-0009 §6). Which tools
 * Codex offers depends on its version and the model, and no flag turns all of
 * them off. So before a version is used, its request is caught on this machine
 * and read; with any tool that acts or reads, Codex is not used at all.
 */
export function createCodexProvider(options: {
  model: string;
  environment: Readonly<Record<string, string | undefined>>;
  run: ModelRunner;
  now?: () => Date;
}): AnswerSynthesisProvider {
  const { model, run, now = () => new Date() } = options;
  const env: Record<string, string> = {
    ...passedOn(options.environment),
    ...switches,
  };
  let checked: { version: string; isSafe: Promise<boolean> } | undefined;

  async function start(
    input: string,
    origin?: string,
  ): Promise<ModelRunResult> {
    return inScratchFolder(({ work, files }) => {
      const instructionsFile = join(files, "instructions.md");
      writeFileSync(instructionsFile, cliSystemPrompt);
      const args = codexArguments(model, instructionsFile, origin);
      if (origin === undefined) {
        return run({ command: "codex", args, input, env, cwd: work });
      }
      const home = join(files, "home");
      mkdirSync(home);
      writeFileSync(join(home, "auth.json"), madeUpSignIn(), { mode: 0o600 });
      const path = env[systemVariable.path];
      const nowhere = "http://127.0.0.1:9";
      return run({
        command: "codex",
        args,
        input,
        env: {
          ...(path === undefined ? {} : { [systemVariable.path]: path }),
          ...switches,
          HOME: home,
          CODEX_HOME: home,
          HTTP_PROXY: nowhere,
          HTTPS_PROXY: nowhere,
          ALL_PROXY: nowhere,
          NO_PROXY: "127.0.0.1",
        },
        cwd: work,
      });
    });
  }

  async function check(): Promise<boolean> {
    const isSafe = await hasOnlyHarmlessTools((origin) =>
      start("This is a check of the tools on offer.", origin),
    );
    if (isSafe === undefined) {
      throw new ModelError("Codex could not be checked for tools.");
    }
    return isSafe;
  }

  async function requireNoTools(): Promise<void> {
    const { status, stdout: version } = await inScratchFolder(({ work }) =>
      run({ command: "codex", args: ["--version"], input: "", env, cwd: work }),
    );
    if (status !== 0) {
      throw new ModelError("Codex does not tell its version.");
    }
    if (checked?.version !== version) {
      const isSafe = check();
      const current = { version, isSafe };
      checked = current;
      isSafe.catch(() => {
        // Not a verdict; the next question makes the check again.
        if (checked === current) {
          checked = undefined;
        }
      });
    }
    if (!(await checked.isSafe)) {
      throw new ModelError(
        "Codex offers its model tools that PAIOS cannot turn off; it is not used.",
      );
    }
  }

  return createSynthesisProvider(async (question) => {
    await requireNoTools();
    const written = readAnswer(await start(cliInput(question)), now());
    return question.schema === undefined ? written : withoutFence(written);
  });
}
