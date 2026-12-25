import * as assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { ChatScope, createChatMemory } from "../../src/paios/knowledge/chat-memory.js";
import { createPeople } from "../../src/paios/people/people.js";
import { createProfileStore } from "../../src/paios/profiles/entries.js";
import { createSynthesisProvider } from "../../src/paios/synthesis/operations.js";
import {
  buildAssistPrompt,
  buildSynthesisPrompt,
  type AnswerSynthesisProvider,
} from "../../src/paios/synthesis/provider.js";
import type { MainModel } from "../../src/paios/synthesis/select.js";
import { answerQuestion, type SuppliedPreferences } from "../../src/paios/telegram/ask.js";
import { runAssistantOnce } from "../../src/paios/telegram/assistant.js";
import { createChatRegistry } from "../../src/paios/telegram/chat-registry.js";
import type { InboundMessage } from "../../src/paios/telegram/messaging.js";
import { FakeClock } from "./clock-contract.js";
import { FakeAssistantProvider, fakeSynthesis, inboundFor } from "./telegram-fakes.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "paios-profiles-chats-"));
  roots.push(root);
  return root;
}

const family = { channel: "telegram", chatId: "-500" } as const;
const entryId = "11111111-1111-4111-8111-111111111111";
const known: SuppliedPreferences = {
  asker: "owner",
  entries: [{ recordId: entryId, person: "wife", text: "avoids window seats" }],
  citations: [
    {
      recordId: entryId,
      sourceReference: `message:${entryId}`,
      title: null,
      fromChat: true,
      elsewhere: true,
      author: "Wife",
      date: "2026-12-01",
    },
  ],
};

test("the prompts name whose preference it is, and who asks", () => {
  const { user } = buildSynthesisPrompt({
    question: "which seats?",
    records: [],
    preferences: known,
  });
  assert.ok(user.includes(`record ${entryId} — wife: avoids window seats`));
  assert.ok(user.includes("the question is from: owner"));
  const { system } = buildAssistPrompt({
    message: "suggest seats",
    context: [],
    preferences: known,
  });
  assert.ok(system.includes("wife: avoids window seats"));
});

test("without entries the prompts say nothing of preferences", () => {
  const none = { asker: "owner", entries: [] };
  const question = { question: "which seats?", records: [] };
  const talk = { message: "suggest seats", context: [] };
  assert.deepEqual(
    buildSynthesisPrompt({ ...question, preferences: none }),
    buildSynthesisPrompt(question),
  );
  assert.deepEqual(
    buildAssistPrompt({ ...talk, preferences: none }),
    buildAssistPrompt(talk),
  );
});

test("a preference answers where the chat holds nothing, but only when it is cited", async () => {
  const chat = {
    memory: createChatMemory(temporaryRoot()),
    scope: ChatScope.of(family),
  };
  const answering = (text: string): ReturnType<typeof answerQuestion> =>
    answerQuestion(
      chat,
      "which seats?",
      createSynthesisProvider(() => Promise.resolve(text)),
      "UTC",
      known,
    );
  const cited = await answering(`Aisle seats [record ${entryId}]`);
  assert.equal(cited.outcome, "answered");
  assert.deepEqual(cited.citations, known.citations);
  const uncited = await answering("Any seats will do.");
  assert.equal(uncited.outcome, "no-sources");
  assert.equal(uncited.answer, "");
});

interface ChatBench {
  /** Every request a model was asked to fill in, and by which model. */
  asked: { model: MainModel; text: string }[];
  clock: FakeClock;
  texts: () => string[];
  /** Has the wife send it, and returns what the assistant sent. */
  hears: (text: string, extra?: Partial<InboundMessage>) => Promise<string[]>;
}

/** An assistant with the owner and the wife in the family chat. */
function bench(main: MainModel = "local"): ChatBench {
  const root = temporaryRoot();
  const asked: { model: MainModel; text: string }[] = [];
  const clock = new FakeClock("2026-06-23T00:00:00.000Z");
  const reading = (model: MainModel): AnswerSynthesisProvider =>
    fakeSynthesis("an answer", (text, schema) => {
      asked.push({ model, text });
      if ("preference1" in schema.properties) {
        return {
          source1: "1",
          preference1: "avoids window seats",
          words1: "never want a window seat",
        };
      }
      return "request" in schema.properties
        ? { request: "profile" }
        : { action: "show" };
    }).provider;
  const people = createPeople(root, {
    ownerId: "100",
    trustedPeople: new Map([["wife", "222"]]),
  });
  const profiles = createProfileStore(root);
  let next = 1;
  return {
    asked,
    clock,
    texts: () => profiles.read("222", family).map(({ text }) => text),
    hears: async (text, extra = {}) => {
      const id = String(next++);
      const telegram = new FakeAssistantProvider([
        inboundFor("text", {
          cursor: id,
          messageId: id,
          senderId: "222",
          workspace: family,
          chatType: "shared",
          addressed: false,
          text,
          ...extra,
        }),
      ]);
      telegram.members.set("-500", ["100", "222"]);
      await runAssistantOnce({
        dataRoot: root,
        tempRoot: join(root, "tmp"),
        provider: telegram,
        models: {
          main,
          providers: {
            local: reading("local"),
            "claude-subscription": reading("claude-subscription"),
            "codex-subscription": reading("codex-subscription"),
          },
        },
        memory: createChatMemory(root),
        chats: createChatRegistry(root, new Set(["-500"])),
        people,
        timeZone: "UTC",
        clock,
      });
      return telegram.sent.map((reply) => reply.text);
    },
  };
}

const neverAgain = "I never want a window seat again";

test("learning uses the model on this machine, whatever serves the chat", async () => {
  const { asked, clock, hears, texts } = bench("claude-subscription");
  clock.advance(15 * 60_000);
  await hears(neverAgain);
  assert.deepEqual(texts(), ["avoids window seats"]);
  assert.deepEqual(asked.map(({ model }) => model), ["local"]);
});

test("what somebody else wrote is not taken for a preference of who forwards it", async () => {
  const { asked, clock, hears, texts } = bench();
  clock.advance(15 * 60_000);
  await hears(neverAgain, { forwarded: true });
  assert.deepEqual(texts(), []);
  assert.deepEqual(asked, []);
});

test("a request for the own profile is answered with its entries", async () => {
  const { clock, hears } = bench();
  clock.advance(15 * 60_000);
  await hears(neverAgain);
  const [reply, ...others] = await hears("what do you know about me?", {
    addressed: true,
  });
  assert.equal(others.length, 0);
  assert.match(reply ?? "", /1\. avoids window seats/);
});

test("the trusted people are the owner and those named, each once", () => {
  const people = createPeople(temporaryRoot(), {
    ownerId: "100",
    trustedPeople: new Map([
      ["wife", "222"],
      ["darling", "222"],
    ]),
  });
  assert.deepEqual(people.trusted().map(({ id }) => id), ["100", "222"]);
  assert.deepEqual(createPeople(temporaryRoot(), {}).trusted(), []);
});
