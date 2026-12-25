import * as assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { switchAutostartOn } from "../../src/paios/assistant-process/autostart.js";
import {
  reportAssistantStatus,
  startAssistant,
  stopAssistant,
} from "../../src/paios/assistant-process/commands.js";
import {
  claimInstance,
  isAssistantRunning,
  readState,
} from "../../src/paios/assistant-process/instance.js";
import type { CliIo } from "../../src/paios/cli-context.js";
import { createPeople, Grant } from "../../src/paios/people/people.js";
import type { MainModel } from "../../src/paios/synthesis/select.js";
import { createChatRegistry } from "../../src/paios/telegram/chat-registry.js";
import { addNote } from "../../src/paios/knowledge/records.js";
import { fakeToken } from "./fake-telegram.js";
import { loopbackBotApi } from "./loopback.js";
import { isAlive, RunningSystem, until } from "./running-system.js";
import { jsonResponse } from "./telegram-fakes.js";

async function openSystem(t: TestContext): Promise<RunningSystem> {
  const system = await RunningSystem.open();
  t.after(() => system.close());
  return system;
}

/** The files of the login service, wherever this system keeps them. */
function definitionFiles(system: RunningSystem): string[] {
  return readdirSync(system.home, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** Takes what a command says, for commands that run in the test itself. */
function captureOutput(): { io: CliIo; text: () => string } {
  const output: string[] = [];
  const write = (text: string): void => {
    output.push(text);
  };
  return { io: { stdout: write, stderr: write }, text: () => output.join("") };
}

/** A PATH on which the tool of the subscription is one that only fails. */
function pathWithStandIn(system: RunningSystem): string {
  const folder = join(system.root, ".local", "tools");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "claude"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  return `${folder}:/usr/bin:/bin`;
}

/** The lines that tell which cloud model serves whom. */
function modelNotices(output: string): string[] {
  return output
    .split("\n")
    .filter((line) => /private chat is served by|serves nobody|which model serves/.test(line));
}

// One after another: making a repository holds up this process, and with it the
// servers of any test beside it, for longer than a command waits on a slow machine.
describe("the assistant commands", () => {
  test("start names everything that is wrong, and starts nothing", async (t) => {
    const system = await openSystem(t);
    system.settings({
      PAIOS_TIME_ZONE: "Europe/Atlantis",
      PAIOS_SYNTHESIS_MODEL: "absent:1b",
    });
    const { exitCode, stderr } = await system.run("start");
    assert.equal(exitCode, 1);
    assert.match(stderr, /PAIOS_TIME_ZONE/);
    assert.match(stderr, /ollama pull absent:1b/);
    assert.equal(isAssistantRunning(system.dataRoot), false);

    system.settings({});
    await system.model.close();
    const without = await system.run("start");
    assert.equal(without.exitCode, 1);
    assert.match(without.stderr, /ollama serve/);
    assert.equal(system.telegram.requests.length, 0);
  });

  test("a second start or serve leaves the running assistant alone", async (t) => {
    const system = await openSystem(t);
    assert.equal((await system.run("start")).exitCode, 0);
    const { pid } = system;

    const again = await system.run("start");
    assert.equal(again.exitCode, 0);
    assert.match(again.stdout, /already running/);
    const serve = await system.run("serve");
    assert.equal(serve.exitCode, 1);
    assert.match(serve.stderr, /already running/);
    assert.equal(system.pid, pid);
    assert.ok(pid !== undefined && isAlive(pid));

    const status = await system.run("status");
    assert.equal(status.exitCode, 0, status.stdout);
    assert.match(status.stdout, /^local model service: reachable$/m);

    // Only its owner reads the log, and it holds neither the token nor a text.
    system.telegram.telegram.message(
      { id: 100, type: "private" },
      { id: 100 },
      { text: "/ask my secret plan" },
    );
    await until(() => system.log.includes('"handled"'), "the question is logged");
    assert.ok(!system.log.includes(fakeToken));
    assert.doesNotMatch(system.log, /secret plan/);
    const log = join(system.dataRoot, "run", "assistant.log");
    assert.equal(statSync(log).mode & 0o777, 0o600);
  });

  for (const { name, settings, chosen, says } of [
    {
      name: "a cloud main model",
      settings: { PAIOS_MAIN_MODEL: "claude-subscription" },
      says: /served by claude-subscription: .*leave this machine/,
    },
    { name: "the local model", settings: {} },
    {
      name: "a cloud model chosen in the chat",
      settings: {},
      chosen: "claude-subscription",
      says: /served by claude-subscription: .*leave this machine/,
    },
    {
      name: "the local model chosen in the chat",
      settings: { PAIOS_MAIN_MODEL: "claude-subscription" },
      chosen: "local",
    },
    {
      name: "a cloud main model and no owner",
      settings: {
        PAIOS_MAIN_MODEL: "claude-subscription",
        TELEGRAM_OWNER_ID: undefined,
        TELEGRAM_ALLOWED_CHAT_IDS: "100",
      },
      says: /serves nobody/,
    },
  ] as {
    name: string;
    settings: Record<string, string | undefined>;
    chosen?: MainModel;
    says?: RegExp;
  }[]) {
    test(`start tells what serve tells of the model, with ${name}`, async (t) => {
      const system = await openSystem(t);
      system.settings(settings);
      if (chosen !== undefined) {
        const people = createPeople(system.dataRoot, { ownerId: "100" });
        const grant = people.authorize(people.identify("100"), "manage permissions");
        assert.ok(grant instanceof Grant);
        createChatRegistry(system.dataRoot).chooseModel(
          grant,
          { channel: "telegram", chatId: "100" },
          chosen,
        );
      }
      const terminal = { PATH: pathWithStandIn(system) };
      const started = await system.run("start", terminal);
      assert.equal(started.exitCode, 0, started.stderr);
      const served = modelNotices(system.log);
      assert.equal(served.length, says === undefined ? 0 : 1);
      assert.match(served[0] ?? "", says ?? /^$/);
      assert.deepEqual(modelNotices(started.stdout), served);

      const again = await system.run("start", terminal);
      assert.match(again.stdout, /already running/);
      assert.deepEqual(modelNotices(again.stdout), served);
    });
  }

  test("start on a running assistant tells of the model the owner has chosen since", async (t) => {
    const system = await openSystem(t);
    const terminal = { PATH: pathWithStandIn(system) };
    const started = await system.run("start", terminal);
    assert.equal(started.exitCode, 0, started.stderr);
    assert.deepEqual(modelNotices(started.stdout), []);

    const { telegram } = system.telegram;
    const choose = async (model: MainModel): Promise<string> => {
      const before = telegram.sent.length;
      telegram.message(
        { id: 100, type: "private" },
        { id: 100 },
        { text: `/model ${model}` },
      );
      await until(() => telegram.sent.length > before, "the choice is confirmed");
      assert.match(telegram.sent.at(-1)?.text ?? "", new RegExp(`is now: ${model}`));
      return (await system.run("start", terminal)).stdout;
    };
    const [notice, ...more] = modelNotices(await choose("claude-subscription"));
    assert.match(notice ?? "", /served by claude-subscription: .*leave this machine/);
    assert.deepEqual(more, []);
    assert.equal(await choose("local"), "The assistant is already running.\n");
  });

  test("start says in its own words when the running assistant has told of no model", async (t) => {
    const system = await openSystem(t);
    const instance = claimInstance(system.dataRoot);
    assert.ok(instance !== undefined);
    t.after(() => {
      instance.release();
    });
    const { exitCode, stdout } = await system.run("start");
    assert.equal(exitCode, 0);
    assert.equal(
      stdout,
      "The assistant is already running.\nIt is not known here which model serves the owner's private chat. Send /model there to see it.\n",
    );
  });

  test("start tells why the assistant ended at once", async (t) => {
    const system = await openSystem(t);
    system.telegram.telegram.refusing.add("getUpdates");
    const { exitCode, stderr } = await system.run("start");
    assert.equal(exitCode, 1);
    assert.match(stderr, /403/);
    assert.ok(!stderr.includes(fakeToken));
    assert.equal(isAssistantRunning(system.dataRoot), false);
  });

  test("start says when Telegram cannot be reached, and the assistant keeps trying", async (t) => {
    const system = await openSystem(t);
    const { telegram } = system.telegram;
    const path = pathWithStandIn(system);
    system.settings({ PAIOS_MAIN_MODEL: "claude-subscription" });
    telegram.failing.add("getUpdates");
    const { io, text } = captureOutput();
    const exitCode = await startAssistant(
      system.root,
      io,
      {
        environment: {
          TELEGRAM_BOT_TOKEN: fakeToken,
          TELEGRAM_OWNER_ID: "100",
          OLLAMA_HOST: system.model.address,
        },
        stdin: () => "",
        launch: {
          program: fileURLToPath(new URL("./loopback-cli.js", import.meta.url)),
          environment: {
            PATH: path,
            [loopbackBotApi]: system.telegram.address,
          },
        },
      },
      { readyWithin: 6_000 },
    );
    assert.equal(exitCode, 1);
    const [notice] = modelNotices(system.log);
    assert.match(notice ?? "", /leave this machine/);
    assert.deepEqual(modelNotices(text()), [notice]);
    assert.match(text(), /^bot: not connected$/m);
    assert.match(text(), /keeps trying/);
    await until(
      () => readState(system.dataRoot)?.bot === false,
      "the failed poll is noted",
    );

    telegram.failing.clear();
    await until(
      async () => (await system.run("status")).exitCode === 0,
      "the bot is connected",
    );
    assert.equal((await system.run("stop")).exitCode, 0);
  });

  test("after a crash the status says so and a start works again", async (t) => {
    const system = await openSystem(t);
    assert.equal((await system.run("start")).exitCode, 0);
    const { pid } = system;
    assert.ok(pid !== undefined);
    process.kill(pid, "SIGKILL");
    await until(() => !isAlive(pid), "the assistant is gone");

    const crashed = await system.run("status");
    assert.equal(crashed.exitCode, 1);
    assert.match(crashed.stdout, /^assistant: not running$/m);
    assert.match(crashed.stdout, /without being stopped/);
    // The id it left behind may belong to another program by now.
    const stop = await system.run("stop");
    assert.equal(stop.exitCode, 0);
    assert.match(stop.stdout, /not running/);

    assert.equal((await system.run("start")).exitCode, 0);
    assert.notEqual(system.pid, pid);
    assert.equal((await system.run("stop")).exitCode, 0);
    const stopped = await system.run("status");
    assert.equal(stopped.exitCode, 1);
    assert.doesNotMatch(stopped.stdout, /without being stopped/);
  });

  test("stopping twice ends a slow answer at once, and the next start gives it", async (t) => {
    const system = await openSystem(t);
    assert.equal((await system.run("start")).exitCode, 0);
    const { pid } = system;
    assert.ok(pid !== undefined);
    let letAnswer = (): void => undefined;
    system.model.held = new Promise((resolve) => {
      letAnswer = resolve;
    });
    addNote(system.dataRoot, { title: "Car", content: "the car plate is AA1234" });
    const { telegram } = system.telegram;
    telegram.message(
      { id: 100, type: "private" },
      { id: 100 },
      { text: "/ask car plate" },
    );
    await until(() => system.model.answering === 1, "the model is at work");

    const { io, text } = captureOutput();
    const context = { environment: {}, stdin: () => "" };
    assert.equal(
      await stopAssistant(system.root, io, context, { stoppedWithin: 500 }),
      1,
    );
    assert.match(text(), /Run this again/);
    assert.ok(isAlive(pid));

    assert.equal((await system.run("stop")).exitCode, 0);
    assert.ok(!isAlive(pid));
    assert.equal(telegram.sent.length, 0);
    assert.doesNotMatch((await system.run("status")).stdout, /without being stopped/);

    letAnswer();
    assert.equal((await system.run("start")).exitCode, 0);
    await until(() => telegram.sent.length > 0, "the answer is sent");
    assert.match(telegram.sent[0]?.text ?? "", /AA1234/);
    assert.equal((await system.run("stop")).exitCode, 0);
  });

  test("the status names an assistant that no longer responds", async (t) => {
    const system = await openSystem(t);
    const instance = claimInstance(system.dataRoot);
    assert.ok(instance !== undefined);
    t.after(() => {
      instance.release();
    });
    for (const part of ["bot", "scheduler", "store"] as const) {
      instance.report(part, true);
    }
    const status = async (): Promise<[number, string]> => {
      const { io, text } = captureOutput();
      const exitCode = await reportAssistantStatus(system.root, io, {
        environment: { OLLAMA_HOST: system.model.address },
        stdin: () => "",
      });
      return [exitCode, text()];
    };
    assert.equal((await status())[0], 0);

    const state = readState(system.dataRoot);
    const seenAt = new Date(Date.now() - 10 * 60_000).toISOString();
    writeFileSync(system.statePath, JSON.stringify({ ...state, seenAt }));
    const [exitCode, output] = await status();
    assert.equal(exitCode, 1);
    assert.match(output, /^assistant: not responding since /m);
  });

  test("a settings file that cannot be read as settings stops the command", async (t) => {
    const system = await openSystem(t);
    writeFileSync(
      join(system.root, ".local", "secrets.env"),
      "TELEGRAM_OWNER_ID=100\nTELEGRAM_BOT_TOKEN=hidden words\n",
    );
    const { exitCode, stderr } = await system.run("start");
    assert.equal(exitCode, 2);
    assert.match(stderr, /line 2/);
    assert.doesNotMatch(stderr, /hidden/);
  });

  test("a start puts a large log aside", async (t) => {
    const system = await openSystem(t);
    const folder = join(system.dataRoot, "run");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "assistant.log"), "x".repeat(6 * 1024 * 1024));
    assert.equal((await system.run("start")).exitCode, 0);
    assert.ok(system.log.length < 10_000);
    assert.equal(statSync(join(folder, "assistant.log.old")).size, 6 * 1024 * 1024);
  });

  test("the status names a store that is locked", async (t) => {
    const system = await openSystem(t);
    assert.equal((await system.run("start")).exitCode, 0);
    const database = new DatabaseSync(join(system.dataRoot, "knowledge.sqlite"), {
      timeout: 5_000,
    });
    try {
      database.exec("BEGIN EXCLUSIVE");
      await until(
        () => readState(system.dataRoot)?.store === false,
        "the store is missed",
      );
      const { exitCode, stdout } = await system.run("status");
      assert.equal(exitCode, 1);
      assert.match(stdout, /^knowledge store: not open$/m);
      assert.match(stdout, /^bot: connected$/m);
    } finally {
      database.close();
    }
  });

  test("autostart is switched on and off, and leaves the running assistant alone", async (t) => {
    const system = await openSystem(t);
    assert.equal((await system.run("start")).exitCode, 0);
    const { pid } = system;

    for (let time = 0; time < 2; time += 1) {
      const on = await system.run("autostart on");
      assert.equal(on.exitCode, 0, on.stderr);
      assert.equal(definitionFiles(system).length, 1);
    }
    const [definition = ""] = definitionFiles(system);
    assert.equal(statSync(definition).mode & 0o777, 0o600);

    // The one started at the login finds the other and ends as a failure does.
    assert.equal(system.logIn().length, 1);
    await until(
      () => system.log.includes("already running"),
      "the second one gives way",
    );
    assert.equal(system.pid, pid);

    const off = await system.run("autostart off");
    assert.equal(off.exitCode, 0, off.stderr);
    assert.deepEqual(definitionFiles(system), []);
    assert.equal(system.logIn().length, 0);
    assert.ok(pid !== undefined && isAlive(pid));
    const again = await system.run("autostart off");
    assert.equal(again.exitCode, 0, again.stderr);
    assert.match(again.stdout, /was not on/);
  });

  test("a stop by the owner is no failure to the login service", async (t) => {
    const system = await openSystem(t);
    assert.equal((await system.run("autostart on")).exitCode, 0);
    const [pid] = system.logIn();
    await until(
      async () => (await system.run("status")).exitCode === 0,
      "the assistant is well",
    );
    assert.equal(system.pid, pid);
    assert.equal((await system.run("stop")).exitCode, 0);
    await until(() => system.exitCodeOf(pid) !== null, "the process has ended");
    assert.equal(system.exitCodeOf(pid), 0);
  });

  test("a second stop is no failure to the login service either", async (t) => {
    const system = await openSystem(t);
    assert.equal((await system.run("autostart on")).exitCode, 0);
    const [pid] = system.logIn();
    await until(
      async () => (await system.run("status")).exitCode === 0,
      "the assistant is well",
    );
    system.model.held = new Promise(() => undefined);
    addNote(system.dataRoot, { title: "Car", content: "the car plate is AA1234" });
    system.telegram.telegram.message(
      { id: 100, type: "private" },
      { id: 100 },
      { text: "/ask car plate" },
    );
    await until(() => system.model.answering === 1, "the model is at work");
    const context = { environment: {}, stdin: () => "" };
    const { io } = captureOutput();
    assert.equal(
      await stopAssistant(system.root, io, context, { stoppedWithin: 500 }),
      1,
    );
    assert.equal(system.exitCodeOf(pid), null);
    assert.equal((await system.run("stop")).exitCode, 0);
    await until(() => pid !== undefined && !isAlive(pid), "the process has ended");
    assert.equal(system.exitCodeOf(pid), 0);
  });

  test("the status finds a local model that is named without a tag", async (t) => {
    const system = await openSystem(t);
    const instance = claimInstance(system.dataRoot);
    assert.ok(instance !== undefined);
    t.after(() => {
      instance.release();
    });
    for (const part of ["bot", "scheduler", "store"] as const) {
      instance.report(part, true);
    }
    const { io, text } = captureOutput();
    const exitCode = await reportAssistantStatus(system.root, io, {
      environment: { PAIOS_SYNTHESIS_MODEL: "mistral" },
      stdin: () => "",
      fetch: () =>
        Promise.resolve(jsonResponse({ models: [{ name: "mistral:latest" }] })),
    });
    assert.equal(exitCode, 0, text());
    assert.doesNotMatch(text(), /not pulled/);
  });

  test("autostart refuses what a login would not know, and names no value", async (t) => {
    const system = await openSystem(t);
    const refused = await system.run("autostart on", {
      PAIOS_CLAUDE_MODEL: "hidden-value",
      CLAUDE_CODE_OAUTH_TOKEN: "hidden-token",
    });
    assert.equal(refused.exitCode, 2);
    assert.match(refused.stderr, /PAIOS_CLAUDE_MODEL/);
    assert.match(refused.stderr, /CLAUDE_CODE_OAUTH_TOKEN/);
    assert.match(refused.stderr, /secrets\.env/);
    assert.doesNotMatch(refused.stderr, /hidden/);

    const homeless = await system.run("autostart on", { HOME: "" });
    assert.equal(homeless.exitCode, 1);
    assert.match(homeless.stderr, /HOME/);

    const broken = await system.run("autostart on", { PATH: `${process.env.PATH ?? ""}:/a\nb` });
    assert.equal(broken.exitCode, 1);
    assert.match(broken.stderr, /control character/);

    assert.equal((await system.run("autostart")).exitCode, 2);
    assert.equal((await system.run("autostart maybe")).exitCode, 2);
    assert.deepEqual(readdirSync(system.home), []);
  });

  test("autostart says when the system is not supported", async (t) => {
    const system = await openSystem(t);
    const { io, text } = captureOutput();
    const exitCode = await switchAutostartOn(
      system.root,
      io,
      {
        environment: {},
        stdin: () => "",
        launch: { program: "/cli.js", environment: { HOME: system.home } },
      },
      { platform: "win32" },
    );
    assert.equal(exitCode, 1);
    assert.match(text(), /macOS and Linux/);
    assert.deepEqual(readdirSync(system.home), []);
  });

  test("an assistant started at a login puts a large log aside", async (t) => {
    const system = await openSystem(t);
    assert.equal((await system.run("autostart on")).exitCode, 0);
    const log = join(system.dataRoot, "run", "assistant.log");
    const old = "x".repeat(6 * 1024 * 1024);
    writeFileSync(log, old);
    system.logIn();
    await until(() => system.log.includes("serving"), "the assistant says so");
    assert.ok(statSync(log).size < 100_000);
    assert.equal(readFileSync(`${log}.old`, "utf8").length, old.length);
  });

  test("a serve in a terminal leaves the log of the background alone", async (t) => {
    const system = await openSystem(t);
    const log = join(system.dataRoot, "run", "assistant.log");
    mkdirSync(join(log, ".."), { recursive: true });
    writeFileSync(log, "x".repeat(6 * 1024 * 1024));
    system.telegram.telegram.refusing.add("getUpdates");
    assert.equal((await system.run("serve")).exitCode, 1);
    assert.equal(existsSync(`${log}.old`), false);
  });
});
