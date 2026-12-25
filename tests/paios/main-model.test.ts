import * as assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { runCli } from "../../src/paios/cli.js";
import { createChatMemory } from "../../src/paios/knowledge/chat-memory.js";
import type { LogEvent } from "../../src/paios/logging.js";
import {
  createPeople,
  Grant,
  MissingGrantError,
} from "../../src/paios/people/people.js";
import {
  ModelError,
  ModelLimitError,
  PaidCreditsError,
} from "../../src/paios/synthesis/model-error.js";
import type { AnswerSynthesisProvider } from "../../src/paios/synthesis/provider.js";
import {
  mainModels,
  modelForChat,
  type MainModel,
} from "../../src/paios/synthesis/select.js";
import type { ModelRun } from "../../src/paios/synthesis/subprocess.js";
import {
  runAssistantOnce,
  type AssistantDeps,
} from "../../src/paios/telegram/assistant.js";
import { createChatRegistry } from "../../src/paios/telegram/chat-registry.js";
import {
  resolveModelConfig,
  TelegramConfigError,
} from "../../src/paios/telegram/config.js";
import { createDialogueStore } from "../../src/paios/telegram/dialogue.js";
import { collectTelegramDiagnostics } from "../../src/paios/telegram/doctor.js";
import type { InboundMessage } from "../../src/paios/telegram/messaging.js";
import { localTime } from "../../src/paios/time-zone.js";
import { FakeClock } from "./clock-contract.js";
import { scriptedClaude } from "./model-fakes.js";
import {
  FakeAssistantProvider,
  fakeSynthesis,
  inboundFor,
  jsonResponse,
  textBody,
} from "./telegram-fakes.js";

const family = { channel: "telegram", chatId: "-500" } as const;
const ownerPrivate = { channel: "telegram", chatId: "100" } as const;
const wifePrivate = { channel: "telegram", chatId: "222" } as const;

const inFamily: Partial<InboundMessage> = { workspace: family, chatType: "shared" };
const inPrivate: Partial<InboundMessage> = { workspace: ownerPrivate, chatType: "private" };

interface Bench {
  root: string;
  deps: AssistantDeps;
  /** Which model was given which words. */
  asked: [MainModel, string][];
  log: LogEvent[];
  say: (text: string, extra?: Partial<InboundMessage>) => Promise<string>;
}

function bench(
  main: MainModel = "local",
  overrides: Partial<Record<MainModel, Partial<AnswerSynthesisProvider>>> = {},
  reads: (text: string) => unknown = () => ({ request: "ask" }),
): Bench {
  const root = mkdtempSync(join(tmpdir(), "paios-main-model-"));
  const asked: [MainModel, string][] = [];
  const log: LogEvent[] = [];
  const provider = (name: MainModel): AnswerSynthesisProvider => ({
    ...fakeSynthesis("600", (text) => {
      asked.push([name, text]);
      return reads(text);
    }).provider,
    ...overrides[name],
  });
  const chats = createChatRegistry(root, new Set(["-500", "222"]));
  const deps: AssistantDeps = {
    dataRoot: root,
    tempRoot: join(root, "tmp"),
    provider: new FakeAssistantProvider([]),
    models: {
      main,
      providers: {
        local: provider("local"),
        "claude-subscription": provider("claude-subscription"),
        "codex-subscription": provider("codex-subscription"),
      },
    },
    memory: createChatMemory(root),
    chats,
    people: createPeople(root, {
      ownerId: "100",
      trustedPeople: new Map([["wife", "222"]]),
    }),
    dialogue: createDialogueStore(),
    timeZone: "Europe/Kyiv",
    // When the messages are sent: nothing is learned from them yet.
    clock: new FakeClock("2026-06-23T00:00:00.000Z"),
    log: (event) => log.push(event),
  };
  let nextId = 1;
  return {
    root,
    deps,
    asked,
    log,
    say: async (text, extra = {}) => {
      const id = nextId++;
      const telegram = new FakeAssistantProvider([
        inboundFor("text", {
          cursor: String(id),
          messageId: String(id),
          senderId: "100",
          text,
          ...inPrivate,
          ...extra,
        }),
      ]);
      await runAssistantOnce({ ...deps, provider: telegram });
      assert.equal(telegram.sent.length, 1);
      return telegram.sent[0]?.text ?? "";
    },
  };
}

function manageGrant(deps: AssistantDeps): Grant<"manage permissions"> {
  const grant = deps.people.authorize(
    deps.people.identify("100"),
    "manage permissions",
  );
  assert.ok(grant instanceof Grant);
  return grant;
}

test("the main model is local unless the setting names another", () => {
  assert.deepEqual(resolveModelConfig({}), {
    main: "local",
    claudeModel: "sonnet",
    codexModel: "gpt-5.5",
  });
  for (const model of mainModels) {
    assert.equal(resolveModelConfig({ PAIOS_MAIN_MODEL: ` ${model} ` }).main, model);
  }
  assert.throws(
    () => resolveModelConfig({ PAIOS_MAIN_MODEL: "gpt" }),
    (error: unknown) =>
      error instanceof TelegramConfigError &&
      /PAIOS_MAIN_MODEL.*local, claude-subscription, codex-subscription/.test(error.message),
  );
});

test("a Claude model that may be billed as credits is refused", () => {
  for (const model of ["opus", "claude-sonnet-5-6", "haiku"]) {
    assert.equal(resolveModelConfig({ PAIOS_CLAUDE_MODEL: model }).claudeModel, model);
  }
  for (const model of ["fable", "claude-fable-5-2", "sonnet[1m]", "opusplan", "--help"]) {
    assert.throws(() => resolveModelConfig({ PAIOS_CLAUDE_MODEL: model }), /PAIOS_CLAUDE_MODEL/, model);
  }
});

test("the name of a Codex model cannot be read as an option", () => {
  assert.equal(resolveModelConfig({ PAIOS_CODEX_MODEL: "gpt-5.5-mini" }).codexModel, "gpt-5.5-mini");
  for (const model of ["-c", "gpt 5", 'a"b']) {
    assert.throws(() => resolveModelConfig({ PAIOS_CODEX_MODEL: model }), /PAIOS_CODEX_MODEL/, model);
  }
});

test("a cloud model serves only the owner's private chat and chats it was chosen for", () => {
  for (const main of mainModels) {
    assert.equal(modelForChat(main, { chosen: undefined, isOwnersPrivate: true }), main);
    assert.equal(modelForChat(main, { chosen: undefined, isOwnersPrivate: false }), "local");
    for (const chosen of mainModels) {
      for (const isOwnersPrivate of [true, false]) {
        assert.equal(modelForChat(main, { chosen, isOwnersPrivate }), chosen);
      }
    }
  }
});

test("the main model answers the owner in private and nobody else", async () => {
  const { asked, say } = bench("claude-subscription");
  await say("what is planned?");
  await say("what is the budget?", inFamily);
  await say("what did I say?", { workspace: wifePrivate, senderId: "222" });
  assert.deepEqual(asked, [
    ["claude-subscription", "what is planned?"],
    ["local", "what is the budget?"],
    ["local", "what did I say?"],
  ]);
});

test("the owner chooses the model of one chat with a command", async () => {
  const { asked, deps, say } = bench();
  const reply = await say("/model codex-subscription", inFamily);
  assert.match(reply, /codex-subscription/);
  assert.match(reply, /leaves? this machine/);
  await say("what is the budget?", inFamily);
  await say("what is the budget?", { ...inFamily, workspace: { ...family, threadId: "7" } });
  await say("what is planned?");
  assert.deepEqual(asked.map(([model]) => model), [
    "codex-subscription",
    "codex-subscription",
    "local",
  ]);
  assert.match(await say("/model", { ...inFamily, senderId: "222" }), /codex-subscription/);
  assert.match(await say("/model"), /: local/);

  await say("/model local", inFamily);
  assert.equal(deps.chats.modelOf(family), "local");
});

test("what was said before a change of the model is not given to the new one", async () => {
  const given: string[] = [];
  const { say } = bench("local", {
    "claude-subscription": {
      converse: (request) => {
        given.push(JSON.stringify(request));
        return Promise.resolve({ reply: "fine" });
      },
    },
  });
  const topic = { ...inFamily, workspace: { ...family, threadId: "7" } };
  for (const place of [inFamily, topic]) {
    await say("/assist", place);
    await say("suggest a present, she is ill?", place);
  }
  await say("/model claude-subscription", inFamily);
  for (const place of [inFamily, topic]) {
    await say("give another idea?", place);
    await say("and one more?", place);
  }
  assert.equal(given.length, 4);
  assert.ok(given.every((request) => !request.includes("she is ill")), given.join("\n"));
  // The new conversation goes on.
  assert.match(given[1] ?? "", /give another idea/);
});

test("a model that does not exist is not chosen", async () => {
  const { deps, say } = bench();
  assert.match(await say("/model gpt"), /local, claude-subscription, codex-subscription/);
  assert.equal(deps.chats.modelOf(ownerPrivate), undefined);
});

test("nobody but the owner changes the model, by command or in words", async () => {
  const { deps, say } = bench("local", {}, () => ({ request: "model" }));
  const wife = { ...inFamily, senderId: "222" };
  for (const text of ["/model claude-subscription", "/model gpt", "use Claude for this chat"]) {
    assert.match(await say(text, wife), /^Manage permissions is not permitted for you/, text);
  }
  assert.equal(deps.chats.modelOf(family), undefined);
});

test("words never change the model; the owner is given the command", async () => {
  const { deps, say } = bench("local", {}, () => ({ request: "model" }));
  assert.match(await say("use Claude for this chat"), /\/model claude-subscription/);
  assert.equal(deps.chats.modelOf(ownerPrivate), undefined);
});

test("the choice is stored only with a grant to manage permissions", () => {
  const { deps } = bench();
  const ask = deps.people.authorize(deps.people.identify("100"), "ask");
  assert.throws(
    () =>
      deps.chats.chooseModel(
        ask as unknown as Grant<"manage permissions">,
        family,
        "claude-subscription",
      ),
    MissingGrantError,
  );
  assert.equal(deps.chats.modelOf(family), undefined);
});

test("the choice moves with the chat and ends when the bot is removed", () => {
  const { deps } = bench();
  const moved = { channel: "telegram", chatId: "-100500" } as const;
  deps.chats.chooseModel(manageGrant(deps), family, "claude-subscription");
  deps.chats.migrate(family, moved.chatId);
  assert.equal(deps.chats.modelOf(family), undefined);
  assert.equal(deps.chats.modelOf(moved), "claude-subscription");
  deps.chats.deactivate(moved);
  assert.equal(deps.chats.modelOf(moved), undefined);
});

test("a choice does not make a chat active", () => {
  const { root, deps } = bench();
  deps.chats.chooseModel(manageGrant(deps), family, "claude-subscription");
  assert.equal(createChatRegistry(root).isActive(family), false);
});

test("a stored model that is not known counts as local", () => {
  const { root, deps } = bench("claude-subscription");
  deps.chats.chooseModel(manageGrant(deps), ownerPrivate, "claude-subscription");
  const database = new DatabaseSync(join(root, "knowledge.sqlite"));
  database.exec("UPDATE chat_models SET model = 'gone'");
  database.close();
  assert.equal(deps.chats.modelOf(ownerPrivate), "local");
});

const reset = new Date("2027-01-15T22:30:00Z");

/** Failures of a model and what the person must read, and must not. */
const failures: [string, ModelError, RegExp][] = [
  ["a limit with a reset time", new ModelLimitError(reset), /usage limit.*resets.*2027-01-16 00:30/],
  ["a limit without one", new ModelLimitError(), /usage limit.*unknown/],
  ["paid credits", new PaidCreditsError(), /paid usage credits.*restart/],
  ["any other failure", new ModelError("Claude Code failed with exit status 1."), /unavailable/],
];

for (const [name, error, expected] of failures) {
  test(`${name} is told and logged, whether reading or answering failed`, async () => {
    const fails = (): Promise<never> => Promise.reject(error);
    const reading = bench("local", { local: { structure: fails } });
    assert.match(await reading.say("what is the budget?"), expected);
    const note = await reading.say("the gift is hidden");
    assert.match(note, /Captured note/);
    assert.match(note, expected);
    const answering = bench("local", { local: { synthesize: fails } }, () => ({
      request: "remember",
    }));
    await answering.say("the budget is 600");
    answering.log.length = 0;
    assert.match(await answering.say("/ask budget"), expected);
    for (const event of [...reading.log, ...answering.log]) {
      assert.equal(event.outcome, "error");
      assert.equal(event.reason, error.message);
    }
    assert.equal(reading.log.length, 2);
    assert.equal(answering.log.length, 1);
  });
}

test("a cloud model that fails is not replaced by the local one, nor the reverse", async () => {
  for (const main of mainModels) {
    const down = { structure: () => Promise.reject(new ModelError("down")) };
    const { asked, say } = bench(main, { [main]: down });
    assert.match(await say("what is planned?"), /unavailable/);
    assert.deepEqual(asked, []);
  }
});

test("the local time is the clock on the family's wall", () => {
  assert.equal(localTime(reset, "Europe/Kyiv"), "2027-01-16 00:30");
  assert.equal(localTime(reset, "UTC"), "2027-01-15 22:30");
});

const settings = { TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_OWNER_ID: "100" };
const ollamaReady = (): Promise<ReturnType<typeof jsonResponse>> =>
  Promise.resolve(jsonResponse({ models: [{ name: "llama3.1:8b" }] }));

test("the doctor names the main model and an invalid setting", async () => {
  const ready = await collectTelegramDiagnostics(
    { ...settings, PAIOS_MAIN_MODEL: "claude-subscription" },
    ollamaReady,
  );
  assert.ok(ready.ready);
  assert.match(ready.summary.join("\n"), /Main model: claude-subscription/);
  const invalid = await collectTelegramDiagnostics(
    { ...settings, PAIOS_MAIN_MODEL: "gpt" },
    ollamaReady,
  );
  assert.ok(!invalid.ready);
  assert.match(invalid.summary.join("\n"), /Problem: PAIOS_MAIN_MODEL/);
});

test("serve refuses an unknown main model", async () => {
  const errors: string[] = [];
  const status = await runCli(
    ["telegram", "serve"],
    mkdtempSync(join(tmpdir(), "paios-main-model-")),
    { stdout: () => undefined, stderr: (text) => errors.push(text) },
    {
      environment: { ...settings, PAIOS_MAIN_MODEL: "gpt" },
      stdin: () => "",
      fetch: () => Promise.reject(new Error("must not be called")),
    },
  );
  assert.equal(status, 2);
  assert.match(errors.join(""), /PAIOS_MAIN_MODEL/);
});

test("serve asks the subscription of the setting and says so at the start", async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), "paios-main-model-"));
  const stop = new AbortController();
  const runs: ModelRun[] = [];
  const sent: string[] = [];
  const output: string[] = [];
  let isDelivered = false;
  const answer = scriptedClaude(() => '{"request":"ask"}');
  const status = await runCli(
    ["telegram", "serve"],
    process.cwd(),
    { stdout: (text) => output.push(text), stderr: () => undefined },
    {
      environment: {
        ...settings,
        PAIOS_MAIN_MODEL: "claude-subscription",
        PAIOS_CLAUDE_MODEL: "haiku",
        PAIOS_DATA_ROOT: dataRoot,
      },
      stdin: () => "",
      signal: stop.signal,
      runModel: (run) => {
        runs.push(run);
        return answer(run);
      },
      fetch: async (url, init) => {
        assert.ok(url.startsWith("https://api.telegram.org/"), url);
        if (!url.includes("/getUpdates")) {
          sent.push((JSON.parse(textBody(init)) as { text: string }).text);
          stop.abort();
          return jsonResponse({ ok: true, result: {} });
        }
        if (isDelivered) {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return jsonResponse({ ok: true, result: [] });
        }
        isDelivered = true;
        return jsonResponse({
          ok: true,
          result: [
            {
              update_id: 1,
              message: {
                message_id: 1,
                date: 1_798_000_000,
                chat: { id: 100, type: "private" },
                from: { id: 100, first_name: "O" },
                text: "what is planned?",
              },
            },
          ],
        });
      },
    },
  );
  assert.equal(status, 0);
  assert.equal(sent.length, 1);
  assert.equal(runs[0]?.command, "claude");
  assert.ok(runs[0]?.args.includes("haiku"));
  assert.match(output.join(""), /claude-subscription/);
});

test("the owner learns that the brief sends messages of the private chat, and only there", async () => {
  const { say } = bench();
  assert.match(await say("/model claude-subscription"), /morning brief.*own messages.*once a day/);
  assert.doesNotMatch(await say("/model claude-subscription", inFamily), /morning brief/);
  assert.doesNotMatch(await say("/model local"), /morning brief/);
});
