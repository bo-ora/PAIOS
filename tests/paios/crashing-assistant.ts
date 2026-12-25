/**
 * One round of the assistant in a process of its own, which ends without
 * warning right before the given step that reaches the disk or the chat. Run by
 * `nothing-lost.test.ts` as: node crashing-assistant.js <data root> <step>
 * [quiet]. It exits with 0 when the round had fewer steps. With "quiet" nothing
 * new is said, so the round only does what an earlier one left. With "reminder"
 * one is asked for, and a second round follows at the time it is due.
 */
import { appendFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";

import { createChatMemory } from "../../src/paios/knowledge/chat-memory.js";
import { createPeople } from "../../src/paios/people/people.js";
import {
  runAssistantOnce,
  type AssistantDeps,
} from "../../src/paios/telegram/assistant.js";
import { createChatRegistry } from "../../src/paios/telegram/chat-registry.js";
import { createFileCursorStore } from "../../src/paios/telegram/cursor-store.js";
import { createTelegramProvider } from "../../src/paios/telegram/telegram-provider.js";
import { FakeClock } from "./clock-contract.js";
import { FakeTelegram, fakeToken, type FakeChat } from "./fake-telegram.js";
import { onlyLocal } from "./model-fakes.js";
import {
  fakeAudioOptions,
  fakeSynthesis,
  inlineTranscription,
  textBody,
  wavBytes,
} from "./telegram-fakes.js";

const [root = "", crashAt = "0", mode] = process.argv.slice(2);
const append = appendFileSync;
let step = 0;

function countStep(): void {
  step += 1;
  if (step === Number(crashAt)) {
    process.exit(9);
  }
}

/**
 * Every opening of the store repeats its settings and its schema. After the
 * first time that changes nothing, so a crash there is one before the next step.
 */
const seen = new Set<unknown>();
function changesNothing(sql: unknown): boolean {
  const repeats = seen.has(sql);
  seen.add(sql);
  return repeats && /^\s*(PRAGMA|CREATE TABLE IF NOT EXISTS)/.test(String(sql));
}

/** Counts every call of a method as a step. */
function counted(owner: object, name: string): void {
  const methods = owner as Record<string, (...args: unknown[]) => unknown>;
  const original = methods[name];
  if (original === undefined) {
    throw new Error(`No method ${name} to count.`);
  }
  methods[name] = function (this: unknown, ...args: unknown[]) {
    if (name !== "exec" || !changesNothing(args[0])) {
      countStep();
    }
    return original.apply(this, args);
  };
}

const family: FakeChat = { id: -500, type: "group" };
const owner = { id: 100, first_name: "Owner" };
const telegram = new FakeTelegram();
const voice = telegram.holdFile("voice", wavBytes());
const clock = new FakeClock("2026-12-24T14:00:00.000Z");
telegram.setTime(clock.now());
if (mode === "reminder") {
  telegram.mention(family, owner, "remind us at 18:00 to book the hotel");
} else if (mode !== "quiet") {
  telegram.message(family, owner, { text: "the bins go out on Friday" });
  telegram.mention(family, owner, "when do the bins go out?");
  telegram.message(family, owner, { voice: { file_id: voice } });
  telegram.message({ id: 100, type: "private" }, owner, {
    text: "The gift budget is 90",
  });
}

const chats = createChatRegistry(root);
chats.activate({ channel: "telegram", chatId: "-500" });
const audio = fakeAudioOptions(root, "buy rice and lentils");

counted(StatementSync.prototype, "run");
counted(DatabaseSync.prototype, "exec");
const files = createRequire(import.meta.url)("node:fs") as object;
for (const name of ["writeFileSync", "renameSync", "rmSync"]) {
  counted(files, name);
}
syncBuiltinESMExports();

const synthesis =
  mode === "reminder"
    ? fakeSynthesis("", (_, schema) =>
        "request" in schema.properties
          ? { request: "reminders" }
          : {
              action: "set",
              what: "book the hotel",
              time: "18:00",
              time_words: "at 18:00",
            },
      )
    : fakeSynthesis("on Friday");

const deps: AssistantDeps = {
  dataRoot: root,
  tempRoot: join(root, "tmp"),
  provider: createTelegramProvider({
    config: { botToken: fakeToken },
    cursorStore: createFileCursorStore(root),
    fetch: async (url, init) => {
      const response = await telegram.fetch(url, init);
      if (url.endsWith("/sendMessage")) {
        const { chat_id: to } = JSON.parse(textBody(init)) as {
          chat_id: string;
        };
        append(join(root, "sent.log"), `${to}\n`);
        countStep();
      }
      return response;
    },
  }),
  models: onlyLocal(synthesis.provider),
  memory: createChatMemory(root),
  chats,
  people: createPeople(root, { ownerId: "100" }),
  transcription: inlineTranscription(root, audio),
  sleep: () => Promise.resolve(),
  clock,
  timeZone: "Europe/Kyiv",
};

await runAssistantOnce(deps);
if (mode === "reminder") {
  clock.set("2026-12-24T16:00:00.000Z");
  await runAssistantOnce(deps);
}
