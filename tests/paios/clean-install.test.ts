import * as assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test, type TestContext } from "node:test";

import { createReminderStore } from "../../src/paios/scheduler/reminders.js";
import { CleanMachine } from "./clean-machine.js";
import { LoopbackTelegram } from "./loopback.js";
import { until } from "./running-system.js";
import { checkout } from "./settings-documents.js";
import { type GuideSystem, movingCommands, setupSteps } from "./setup-guide.js";

const owner = { id: 100, first_name: "Owner" };
const privateChat = { id: 100, type: "private" } as const;

async function openTelegram(t: TestContext): Promise<LoopbackTelegram> {
  const telegram = new LoopbackTelegram();
  await telegram.listen();
  t.after(() => telegram.close());
  return telegram;
}

async function openMachine(
  t: TestContext,
  system: GuideSystem,
  telegram: LoopbackTelegram,
): Promise<CleanMachine> {
  const machine = await CleanMachine.open(system, telegram);
  t.after(() => machine.close());
  return machine;
}

/** Does the steps of the guide from one number to another. */
async function followSteps(
  machine: CleanMachine,
  system: GuideSystem,
  [first, last]: readonly [number, number],
  values: Readonly<Record<string, string | undefined>>,
): Promise<string> {
  const printed: string[] = [];
  for (const step of setupSteps(system)) {
    if (step.number >= first && step.number <= last) {
      printed.push(...(await machine.follow(step, values)));
    }
  }
  return printed.join("\n");
}

const answersOf = (telegram: LoopbackTelegram): Record<string, string> => ({
  TELEGRAM_BOT_TOKEN: telegram.telegram.token,
  TELEGRAM_OWNER_ID: String(owner.id),
  PAIOS_TIME_ZONE: "Europe/Kyiv",
});

async function succeeds(machine: CleanMachine, commands: string): Promise<string> {
  const { exitCode, stdout, stderr } = await machine.type(commands);
  assert.equal(exitCode, 0, `${stdout}${stderr}`);
  return stdout;
}

// One after another, as the tests of the assistant commands.
describe("the setup in the guide", () => {
  // Only `uname` says Linux here: Node.js still writes the login file of this
  // system. `autostart.test.ts` covers the files of both.
  test("leads to a running assistant on Linux", async (t) => {
    const telegram = await openTelegram(t);
    const machine = await openMachine(t, "Linux", telegram);
    const printed = await followSteps(machine, "Linux", [1, 7], {
      ...answersOf(telegram),
      PAIOS_WHISPER_MODEL_PATH: undefined,
    });
    assert.match(printed, /^Assistant: ready$/m);
    assert.match(printed, /^ready$/m);
    assert.notEqual(machine.pid, undefined);
    assert.equal(machine.changes(), "");
  });

  test("moves the assistant and its memory to another machine", async (t) => {
    const telegram = await openTelegram(t);
    const old = await openMachine(t, "macOS", telegram);
    const values = {
      ...answersOf(telegram),
      PAIOS_WHISPER_MODEL_PATH: undefined,
    };
    await followSteps(old, "macOS", [1, 6], values);
    telegram.telegram.message(privateChat, owner, {
      text: "The boiler code is 4711",
    });
    await until(() => telegram.telegram.sent.length > 0, "the bot replies");
    createReminderStore(old.dataRoot).add({
      source: "1/1",
      workspace: { channel: "telegram", chatId: String(privateChat.id) },
      authorId: String(owner.id),
      text: "book the hotel",
      dueAt: new Date(Date.now() + 3_600_000).toISOString(),
      timeZone: "Europe/Kyiv",
    });

    const moving = movingCommands();
    await succeeds(old, moving.old);
    assert.equal(old.pid, undefined, "the old bot is off");

    const fresh = await openMachine(t, "Linux", telegram);
    await succeeds(fresh, "mkdir -p .local");
    // What the guide says to bring along.
    cpSync(join(old.home, "paios-backup"), join(fresh.home, "paios-backup"), {
      recursive: true,
    });
    copyFileSync(
      join(old.root, ".local", "secrets.env"),
      join(fresh.root, ".local", "secrets.env"),
    );
    await followSteps(fresh, "Linux", [1, 5], values);
    await succeeds(fresh, moving.new);
    await followSteps(fresh, "Linux", [6, 6], values);

    assert.notEqual(fresh.pid, undefined);
    assert.match(await succeeds(fresh, "./paios knowledge search 4711"), /boiler/);
    assert.deepEqual(
      createReminderStore(fresh.dataRoot)
        .scheduled({ channel: "telegram", chatId: String(privateChat.id) })
        .map(({ text }) => text),
      ["book the hotel"],
    );
  });
});

test("every link in the guide leads to a heading or a file", () => {
  const guide = readFileSync(join(checkout, "HOW_TO_USE.md"), "utf8");
  const headings = new Set(
    [...guide.matchAll(/^#+ (.+)$/gm)].map(([, title = ""]) =>
      title
        .toLowerCase()
        .replace(/[^\p{L}\p{N} _-]/gu, "")
        .replaceAll(" ", "-"),
    ),
  );
  const targets = [...guide.matchAll(/\]\(([^)\s]+)\)/g)]
    .map(([, target = ""]) => target)
    .filter((target) => !target.startsWith("https://"));
  assert.ok(targets.length > 10);
  assert.deepEqual(
    targets.filter((target) =>
      target.startsWith("#")
        ? !headings.has(target.slice(1))
        : !existsSync(join(checkout, target.split("#")[0] ?? "")),
    ),
    [],
  );
});
