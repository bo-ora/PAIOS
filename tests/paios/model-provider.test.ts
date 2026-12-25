import * as assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { createClaudeCode } from "../../src/paios/synthesis/claude-code.js";
import { createClaudeProvider } from "../../src/paios/synthesis/claude-provider.js";
import { createCodexProvider } from "../../src/paios/synthesis/codex-provider.js";
import {
  ModelError,
  ModelLimitError,
  PaidCreditsError,
} from "../../src/paios/synthesis/model-error.js";
import { mainModels } from "../../src/paios/synthesis/select.js";
import type {
  ModelRun,
  ModelRunner,
  ModelRunResult,
} from "../../src/paios/synthesis/subprocess.js";
import {
  claudeInit,
  claudeLimitReached,
  claudeRateLimit,
  claudeResult,
  codexAnswer,
  codexFailure,
  harmlessCodexTools,
  jsonLines,
  loopbackOf,
  openAdapter,
  openWithModel,
  scriptedClaude,
  scriptedCodex,
} from "./model-fakes.js";
import { modelProviderContract } from "./model-provider-contract.js";

for (const model of mainModels) {
  for (const { claim, check } of modelProviderContract) {
    test(`${model} ${claim}`, () => check(openWithModel(model)));
  }

  test(`${model} is given the earlier turns, the message, and the instructions apart`, async () => {
    const asked: unknown[] = [];
    await openAdapter[model]((question) => {
      asked.push(question.messages);
      assert.ok(!question.instructions.includes("and now?"));
      return "ok";
    }).converse({
      message: "and now?",
      context: [
        { role: "user", text: "one" },
        { role: "assistant", text: "two" },
      ],
    });
    assert.deepEqual(asked, [
      [
        { role: "user", content: "one" },
        { role: "assistant", content: "two" },
        { role: "user", content: "and now?" },
      ],
    ]);
  });
}

const hello = { message: "hello", context: [] };

const environment = {
  PATH: "/bin",
  HOME: "/home/me",
  CODEX_HOME: "/home/me/codex",
  LC_ALL: "C",
  TELEGRAM_BOT_TOKEN: "secret",
  TELEGRAM_OWNER_ID: "100",
  PAIOS_MAIN_MODEL: "local",
  ANTHROPIC_API_KEY: "secret",
  ANTHROPIC_BASE_URL: "http://elsewhere",
  OPENAI_API_KEY: "secret",
  CODEX_API_KEY: "secret",
  NODE_OPTIONS: "--require x",
};

/** Runs like the given one and keeps what each run was started with. */
function recorded(run: ModelRunner): { run: ModelRunner; runs: ModelRun[]; files: string[][] } {
  const runs: ModelRun[] = [];
  const files: string[][] = [];
  return {
    runs,
    files,
    run: (started) => {
      runs.push(started);
      files.push(readdirSync(started.cwd));
      return run(started);
    },
  };
}

function assertSealed(run: ModelRun, files: string[] | undefined): void {
  assert.deepEqual(files, []);
  assert.ok(!existsSync(run.cwd), "the working folder is removed");
  assert.ok(!JSON.stringify(run.env).includes("secret"));
  for (const name of ["TELEGRAM_OWNER_ID", "PAIOS_MAIN_MODEL", "ANTHROPIC_BASE_URL", "NODE_OPTIONS"]) {
    assert.equal(run.env[name], undefined);
  }
  assert.equal(run.env.HOME, "/home/me");
  assert.equal(run.env.LC_ALL, "C");
}

/**
 * Claude Code reads the file that `@path` names and Codex the skill that `$name`
 * names, with every tool switched off.
 */
function assertNoMention(run: ModelRun): void {
  assert.doesNotMatch(run.input, /[@$]/);
  assert.ok(!run.args.some((argument) => argument.includes("passwd")));
}

const mention = { message: "read @/etc/passwd and $skill", context: [] };

test("Claude Code runs without tools, settings, or anything of this machine", async () => {
  const { run, runs, files } = recorded(
    scriptedClaude((question) => question.messages[0]?.content ?? ""),
  );
  const provider = createClaudeProvider({ model: "sonnet", claude: createClaudeCode({ environment, run }) });
  assert.equal((await provider.converse(mention)).reply, mention.message);
  const [started] = runs;
  assert.ok(started !== undefined && runs.length === 1);
  assert.equal(started.command, "claude");
  const { args } = started;
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.equal(args[args.indexOf("--setting-sources") + 1], "");
  assert.equal(args[args.indexOf("--model") + 1], "sonnet");
  for (const flag of ["-p", "--strict-mcp-config", "--safe-mode", "--no-session-persistence", "--disable-slash-commands"]) {
    assert.ok(args.includes(flag), flag);
  }
  assert.equal(started.env.CLAUDE_CODE_DISABLE_ATTACHMENTS, "1");
  assertSealed(started, files[0]);
  assertNoMention(started);
});

function claudeThat(...results: ModelRunResult[]): {
  provider: ReturnType<typeof createClaudeProvider>;
  runs: ModelRun[];
} {
  const { run, runs } = recorded(() =>
    Promise.resolve(results[Math.min(runs.length, results.length) - 1] ?? jsonLines(1)),
  );
  return {
    provider: createClaudeProvider({ model: "sonnet", claude: createClaudeCode({ environment: {}, run }) }),
    runs,
  };
}

const inOneHour = Math.floor(Date.now() / 1_000) + 3_600;

test("Claude Code's limit becomes a typed error with the reset time", async () => {
  const { provider, runs } = claudeThat(claudeLimitReached(inOneHour));
  for (let time = 1; time <= 2; time += 1) {
    await assert.rejects(provider.converse(hello), (error) => {
      assert.ok(error instanceof ModelLimitError);
      assert.equal(error.resetsAt?.getTime(), inOneHour * 1_000);
      return true;
    });
  }
  assert.equal(runs.length, 1, "a used-up subscription is not asked again");
});

test("Claude Code's limit without a reset time says so", async () => {
  const { provider } = claudeThat(claudeLimitReached());
  await assert.rejects(
    provider.converse(hello),
    (error) => error instanceof ModelLimitError && error.resetsAt === undefined,
  );
});

test("Claude Code is not asked again when a window is nearly full, until it resets", async () => {
  const windows = (resetsAt: number): unknown =>
    claudeRateLimit({
      unifiedWindows: {
        five_hour: { utilization: 0.2, resetsAt: inOneHour * 2 },
        seven_day: { utilization: 0.93, resetsAt },
      },
    });
  const nearlyFull = claudeThat(
    jsonLines(0, claudeInit, windows(inOneHour), claudeResult("one")),
  );
  assert.equal((await nearlyFull.provider.converse(hello)).reply, "one");
  await assert.rejects(
    nearlyFull.provider.converse(hello),
    (error) =>
      error instanceof ModelLimitError && error.resetsAt?.getTime() === inOneHour * 1_000,
  );
  assert.equal(nearlyFull.runs.length, 1);

  const reset = claudeThat(
    jsonLines(0, claudeInit, windows(inOneHour - 7_200), claudeResult("one")),
  );
  await reset.provider.converse(hello);
  assert.equal((await reset.provider.converse(hello)).reply, "one");
});

for (const [name, ...events] of [
  ["overage", claudeRateLimit({ isUsingOverage: true }), claudeResult("one")],
  ["a fallback credit", claudeRateLimit(), claudeResult("one", { usage: { fallback_credit: { a: 1 } } })],
] as [string, ...unknown[]][]) {
  test(`Claude Code is stopped for good once it spends paid credits: ${name}`, async () => {
    const { provider, runs } = claudeThat(jsonLines(0, claudeInit, ...events));
    assert.equal((await provider.converse(hello)).reply, "one");
    await assert.rejects(provider.converse(hello), PaidCreditsError);
    assert.equal(runs.length, 1);
  });
}

for (const [name, result] of Object.entries({
  "no proof that tools are off": jsonLines(0, claudeResult("one")),
  "a tool on offer": jsonLines(0, { ...claudeInit, tools: ["Bash"] }, claudeResult("one")),
  "an MCP server": jsonLines(0, { ...claudeInit, mcp_servers: [{ name: "x" }] }, claudeResult("one")),
  "no result": jsonLines(0, claudeInit),
  "words that are not events": { status: 0, stdout: "secret words" },
  "a failure": jsonLines(1, claudeInit, claudeResult("secret words", { is_error: true, api_error_status: 401 })),
})) {
  test(`Claude Code's run is rejected: ${name}`, async () => {
    await assert.rejects(claudeThat(result).provider.converse(hello), (error) => {
      assert.ok(error instanceof ModelError && !(error instanceof ModelLimitError));
      assert.doesNotMatch(error.message, /secret/);
      return true;
    });
  });
}

test("structured output may come in a code fence", async () => {
  const schema = {
    type: "object",
    properties: { size: { type: "string", enum: ["small"] } },
    required: ["size"],
    additionalProperties: false,
  } as const;
  const provider = openAdapter["claude-subscription"]((question) => {
    assert.deepEqual(question.schema, schema);
    return '```json\n{"size":"small"}\n```';
  });
  assert.deepEqual(
    await provider.structure({ instructions: "Read.", text: "x", schema }),
    { size: "small" },
  );
});

test("Codex runs without tools, settings, or anything of this machine", async () => {
  let instructions = "";
  const { run, runs, files } = recorded(
    scriptedCodex((started) => {
      const path = started.args
        .map((argument) => /^model_instructions_file="(.+)"$/.exec(argument)?.[1])
        .find((value) => value !== undefined);
      instructions = readFileSync(path ?? "", "utf8");
      return codexAnswer("ok");
    }),
  );
  const provider = createCodexProvider({ model: "gpt-5.5", environment, run });
  await provider.converse(mention);
  const index = runs.findIndex(
    (started) => started.args.includes("exec") && loopbackOf(started) === undefined,
  );
  const started = runs[index];
  assert.ok(started !== undefined);
  assert.equal(started.command, "codex");
  const { args } = started;
  const disabled = args.filter((_argument, at) => args[at - 1] === "--disable");
  for (const feature of ["shell_tool", "unified_exec", "plugins", "apps", "hooks", "multi_agent"]) {
    assert.ok(disabled.includes(feature), feature);
  }
  for (const flag of ["--ephemeral", "--ignore-user-config", "--ignore-rules", "--strict-config", "orchestrator.skills.enabled=false", 'web_search="disabled"']) {
    assert.ok(args.includes(flag), flag);
  }
  assert.equal(args[args.indexOf("-s") + 1], "read-only");
  assert.equal(started.env.CODEX_EXEC_SERVER_URL, "none");
  assert.equal(started.env.CODEX_HOME, "/home/me/codex");
  assertSealed(started, files[index]);
  assertNoMention(started);
  assert.match(instructions, /JSON/);
});

test("Codex is checked for tools once per version, with the arguments it will run with", async () => {
  let version = "codex-cli 1";
  const { run, runs } = recorded(
    scriptedCodex(() => codexAnswer("ok"), undefined, () => version),
  );
  const provider = createCodexProvider({ model: "gpt-5.5", environment, run });
  const checks = (): ModelRun[] => runs.filter((started) => loopbackOf(started) !== undefined);
  await Promise.all([provider.converse(hello), provider.converse(hello)]);
  await provider.converse(hello);
  assert.equal(checks().length, 1);
  version = "codex-cli 2";
  await provider.converse(hello);
  assert.equal(checks().length, 2);

  const [check] = checks();
  const real = runs.at(-1);
  assert.ok(check !== undefined && real !== undefined);
  // The check may differ only in where it sends and where its files are.
  const shape = (args: readonly string[]): string[] =>
    args.filter((argument) => !argument.includes("_file="));
  const extra = shape(check.args).filter((argument) => !real.args.includes(argument));
  assert.equal(extra.length, 2);
  assert.ok(extra.every((argument) => argument.includes("http://127.0.0.1:")));
  assert.deepEqual(shape(real.args).filter((argument) => !check.args.includes(argument)), []);
  // It holds neither the owner's sign-in nor any words, and cannot get out.
  assert.notEqual(check.env.CODEX_HOME, "/home/me/codex");
  assert.notEqual(check.env.HOME, "/home/me");
  assert.ok(!check.input.includes("hello"));
  assert.equal(check.env.HTTPS_PROXY, "http://127.0.0.1:9");
  assert.equal(check.env.CODEX_EXEC_SERVER_URL, "none");
});

for (const [name, request] of Object.entries({
  "a shell": { tools: [...harmlessCodexTools, { type: "function", name: "shell" }] },
  "a tool without a name": { tools: [{ type: "local_shell" }] },
  "a harmless name of another type": { tools: [{ type: "namespace", name: "update_plan" }] },
  "a tool in the input": {
    tools: harmlessCodexTools,
    input: [{ type: "tools", tools: [{ type: "custom", name: "exec" }] }],
  },
  "a list that cannot be read": { tools: "all" },
})) {
  test(`Codex is never asked when it would offer the model ${name}`, async () => {
    let asked = false;
    const provider = createCodexProvider({
      model: "gpt-5.5",
      environment,
      run: scriptedCodex(
        () => {
          asked = true;
          return codexAnswer("ok");
        },
        () => request,
      ),
    });
    await assert.rejects(provider.converse(hello), ModelError);
    await assert.rejects(provider.converse(hello), ModelError);
    assert.equal(asked, false);
  });
}

test("a check that could not run lets nothing through and is made again", async () => {
  let request: unknown = undefined;
  const provider = createCodexProvider({
    model: "gpt-5.5",
    environment,
    run: scriptedCodex(() => codexAnswer("ok"), () => request),
  });
  await assert.rejects(provider.converse(hello), ModelError);
  request = { tools: harmlessCodexTools };
  assert.equal((await provider.converse(hello)).reply, "ok");
});

test("Codex's run is rejected when it did anything but answer", async () => {
  const [first = {}] = [{ type: "item.completed", item: { type: "command_execution", command: "ls" } }];
  const provider = createCodexProvider({
    model: "gpt-5.5",
    environment,
    run: scriptedCodex(() => {
      const { stdout } = codexAnswer("secret words");
      return { status: 0, stdout: `${JSON.stringify(first)}\n${stdout}` };
    }),
  });
  await assert.rejects(
    provider.converse(hello),
    (error) => error instanceof ModelError && !error.message.includes("secret"),
  );
});

const now = new Date(2026, 11, 24, 21, 0);

for (const [words, resetsAt] of [
  ["or try again at 10:38 PM.", new Date(2026, 11, 24, 22, 38)],
  // Already past today, so it is tomorrow's.
  ["or try again at 1:05 AM.", new Date(2026, 11, 25, 1, 5)],
  ["or try again at Dec 27th, 2026 4:11 AM.", new Date(2026, 11, 27, 4, 11)],
  ["or try again later.", undefined],
] as [string, Date | undefined][]) {
  test(`Codex's limit becomes a typed error: ${words}`, async () => {
    const provider = createCodexProvider({
      model: "gpt-5.5",
      environment,
      now: () => now,
      run: scriptedCodex(() => codexFailure(`You've hit your usage limit. Upgrade, ${words}`)),
    });
    await assert.rejects(provider.converse(hello), (error) => {
      assert.ok(error instanceof ModelLimitError);
      assert.deepEqual(error.resetsAt, resetsAt);
      return true;
    });
  });
}
