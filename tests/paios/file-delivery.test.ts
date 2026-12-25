import * as assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { LogEvent } from "../../src/paios/logging.js";
import { DeliveryError } from "../../src/paios/telegram/messaging.js";
import { createRequestLanes } from "../../src/paios/telegram/request-lanes.js";
import {
  createRequestQueue,
  type StoredReply,
} from "../../src/paios/telegram/request-queue.js";
import { createTelegramProvider } from "../../src/paios/telegram/telegram-provider.js";
import { FakeTelegram, fakeToken } from "./fake-telegram.js";
import { inboundFor, memoryCursorStore } from "./telegram-fakes.js";

const file = { name: "trip.html", mediaType: "text/html", content: "<p>Lyon</p>" };
const reply: StoredReply = { text: "Here is the report.", file };

interface Desk {
  telegram: FakeTelegram;
  logged: LogEvent[];
  /** How often the reply was worked out. */
  answers: () => number;
  /** Handles what waits, as a newly started bot does. */
  round: () => Promise<void>;
  provider: ReturnType<typeof createTelegramProvider>;
}

/** One question waits in the family chat; the answer comes with a file. */
function desk(answer: StoredReply = reply): Desk {
  const root = mkdtempSync(join(tmpdir(), "paios-file-delivery-"));
  const telegram = new FakeTelegram();
  const provider = createTelegramProvider({
    config: { botToken: fakeToken },
    fetch: telegram.fetch,
    cursorStore: memoryCursorStore(),
  });
  createRequestQueue(root).add({
    kind: "message",
    message: inboundFor("text", {
      text: "a report",
      workspace: { channel: "telegram", chatId: "-500", threadId: "7" },
    }),
  });
  const logged: LogEvent[] = [];
  let answers = 0;
  return {
    telegram,
    logged,
    provider,
    answers: () => answers,
    async round() {
      const lanes = createRequestLanes({
        queue: createRequestQueue(root),
        provider,
        work: () => {
          answers += 1;
          return Promise.resolve({ outcome: "handled", reply: answer });
        },
        serves: () => true,
        log: (event) => logged.push(event),
        retry: { sleep: () => Promise.resolve() },
      });
      lanes.wake();
      await lanes.idle();
    },
  };
}

test("a file is sent before the words about it, to the same thread", async () => {
  const { telegram, round } = desk();
  await round();
  assert.deepEqual(telegram.methods, ["sendDocument", "sendMessage"]);
  assert.deepEqual(telegram.documents, [{ chatId: "-500", threadId: "7", ...file }]);
  assert.deepEqual(telegram.sent.map(({ text }) => text), [reply.text]);
  await round();
  assert.equal(telegram.methods.length, 2);
});

test("a file that got through is not sent again when the words did not", async () => {
  const { telegram, round, answers } = desk();
  telegram.failing.add("sendMessage");
  await round();
  assert.equal(telegram.sent.length, 0);
  telegram.failing.clear();
  await round();
  assert.equal(telegram.documents.length, 1);
  assert.equal(telegram.sent.length, 1);
  assert.equal(answers(), 1);
});

test("a file that could not be sent now is sent later, and made once", async () => {
  const { telegram, round, answers } = desk();
  telegram.failing.add("sendDocument");
  await round();
  assert.deepEqual([telegram.documents.length, telegram.sent.length], [0, 0]);
  telegram.failing.clear();
  await round();
  assert.deepEqual([telegram.documents.length, telegram.sent.length], [1, 1]);
  assert.equal(answers(), 1);
});

test("a file refused for good is told, and nothing claims it was sent", async () => {
  const { telegram, round, logged } = desk();
  telegram.refusing.add("sendDocument");
  await round();
  assert.deepEqual(telegram.sent.map(({ text }) => text), [
    "I made a file for you, but Telegram did not accept it.",
  ]);
  assert.equal(telegram.methods.filter((name) => name === "sendDocument").length, 1);
  assert.equal(logged.at(-1)?.outcome, "undeliverable");
  await round();
  assert.equal(telegram.sent.length, 1);
});

test("a server error for a file is temporary and a refusal is not", async () => {
  const { telegram, provider } = desk();
  const send = (): Promise<void> =>
    provider.sendFile({ workspace: { channel: "telegram", chatId: "1" }, file });
  telegram.failing.add("sendDocument");
  await assert.rejects(send(), (error) => error instanceof DeliveryError && error.retryable);
  telegram.failing.clear();
  telegram.refusing.add("sendDocument");
  await assert.rejects(send(), (error) => error instanceof DeliveryError && !error.retryable);
});

const image = { name: "food.png", mediaType: "image/png", base64: "iVBORwD/" } as const;

test("an image waits on the disk and is shown in the chat before its words", async () => {
  const { telegram, round, answers } = desk({ text: "Here is the chart.", file: image });
  telegram.failing.add("sendPhoto");
  await round();
  assert.deepEqual([telegram.photos.length, telegram.sent.length], [0, 0]);
  telegram.failing.clear();
  telegram.methods.length = 0;
  await round();
  assert.deepEqual(telegram.methods, ["sendPhoto", "sendMessage"]);
  assert.deepEqual(telegram.photos, [{ chatId: "-500", threadId: "7", ...image }]);
  assert.equal(answers(), 1);
});

test("an image refused for good is told, and nothing claims it was sent", async () => {
  const { telegram, round } = desk({ text: "Here is the chart.", file: image });
  telegram.refusing.add("sendPhoto");
  await round();
  assert.deepEqual(telegram.sent.map(({ text }) => text), [
    "I made a file for you, but Telegram did not accept it.",
  ]);
});
