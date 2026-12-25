import * as assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import {
  ChatScope,
  createChatMemory,
  type ChatRecord,
} from "../../src/paios/knowledge/chat-memory.js";
import { createPeople, MissingGrantError } from "../../src/paios/people/people.js";
import {
  processMessage,
  runAssistantOnce,
  type AssistantDeps,
} from "../../src/paios/telegram/assistant.js";
import { createChatRegistry } from "../../src/paios/telegram/chat-registry.js";
import { importHistory } from "../../src/paios/telegram/history-import.js";
import {
  DeliveryError,
  type InboundMessage,
  type Workspace,
} from "../../src/paios/telegram/messaging.js";
import { createTelegramProvider } from "../../src/paios/telegram/telegram-provider.js";
import { fakeBot, FakeTelegram, fakeToken } from "./fake-telegram.js";
import { onlyLocal } from "./model-fakes.js";
import { FakeAssistantProvider, fakeSynthesis, inboundFor } from "./telegram-fakes.js";

const family: Workspace = { channel: "telegram", chatId: "-500" };
const scope = ChatScope.of(family);

const rent = {
  id: 1,
  type: "message",
  date: "2025-03-01T10:00:00",
  from: "Owner",
  from_id: "user100",
  text: "Rent goes up",
};

function exportOf(messages: unknown[], extra: object = {}): string {
  return JSON.stringify({ name: "Family", type: "private_group", id: 42, messages, ...extra });
}

interface Bench {
  deps: AssistantDeps;
  provider: FakeAssistantProvider;
  downloads: () => number;
  /** Attaches a file with this content, addressed to the bot. */
  attach: (content: string, extra?: Partial<InboundMessage>) => Promise<string>;
  remembered: () => ChatRecord[];
}

function bench(timeZone = "Europe/Kyiv"): Bench {
  const root = mkdtempSync(join(tmpdir(), "paios-import-"));
  const provider = new FakeAssistantProvider([]);
  let content = "";
  let downloads = 0;
  provider.downloadAttachment = () => {
    downloads += 1;
    return Promise.resolve(Buffer.from(content, "utf8"));
  };
  const deps: AssistantDeps = {
    dataRoot: root,
    tempRoot: join(root, "tmp"),
    provider,
    models: onlyLocal(fakeSynthesis("600").provider),
    memory: createChatMemory(root),
    chats: createChatRegistry(root),
    people: createPeople(root, { ownerId: "100", trustedPeople: new Map() }),
    sleep: () => Promise.resolve(),
    timeZone,
  };
  return {
    deps,
    provider,
    downloads: () => downloads,
    attach: async (given, extra = {}) => {
      content = given;
      const message = inboundFor("document", {
        workspace: family,
        chatType: "shared",
        text: "@bot import this",
        prompt: "import this",
        attachment: { reference: "file", originalName: "result.json" },
        ...extra,
      });
      return (await processMessage(message, deps)).text;
    },
    remembered: () =>
      deps.memory.between(scope, {
        since: "1970-01-01T00:00:00.000Z",
        until: "2100-01-01T00:00:00.000Z",
      }),
  };
}

function facts(records: ChatRecord[]): unknown[] {
  return records.map(({ normalizedText, message }) => [
    message?.authorId,
    message?.authorName,
    message?.sentAt,
    normalizedText,
  ]);
}

test("reads authors, times, and formatted text", async () => {
  const { attach, remembered } = bench();
  const reply = await attach(
    exportOf([
      // The exact instant wins over the clock of whoever made the export.
      { ...rent, date_unixtime: "1740823200", date: "2025-03-01T23:00:00" },
      // Without it the clock is that of the family: summer time from 30 March.
      { ...rent, id: 2, date: "2025-04-01T10:00:00", from_id: "channel9", from: "News" },
      {
        ...rent,
        id: 3,
        date: "2025-04-02T10:00:00",
        from: null,
        text: ["see ", { type: "link", text: "example.org" }, " and ", { type: "bold", text: "decide" }],
      },
    ]),
  );
  assert.match(reply, /^Imported 3, skipped 0\./);
  assert.deepEqual(facts(remembered()), [
    ["100", "Owner", "2025-03-01T10:00:00.000Z", "Rent goes up"],
    [null, "News", "2025-04-01T07:00:00.000Z", "Rent goes up"],
    ["100", null, "2025-04-02T07:00:00.000Z", "see example.org and decide"],
  ]);
});

test("counts service messages nowhere and tells what else was left out", async () => {
  const { attach, remembered } = bench();
  const reply = await attach(
    exportOf([
      { id: 1, type: "service", date: "2025-03-01T10:00:00", action: "create_group" },
      { ...rent, id: 2 },
      { ...rent, id: 3, text: "", photo: "photos/1.jpg" },
      { ...rent, id: 4, text: [" \n"] },
      { ...rent, id: 5, date: "2025-13-45T10:00:00" },
      { ...rent, id: 6, date: undefined },
      { ...rent, id: 7, text: 5 },
      { ...rent, id: undefined },
      null,
      "text",
    ]),
  );
  assert.match(reply, /^Imported 1, skipped 0\./);
  assert.match(reply, /2 without text/);
  assert.match(reply, /6 that I could not read/);
  assert.equal(remembered().length, 1);
});

test("does not remember its own replies as something people said", async () => {
  const { attach, provider, remembered } = bench();
  provider.botId = "777";
  const reply = await attach(
    exportOf([rent, { ...rent, id: 2, from: "PAIOS", from_id: "user777", text: "The budget is 600" }]),
  );
  assert.match(reply, /^Imported 1, skipped 0\./);
  assert.match(reply, /1 of my own/);
  assert.deepEqual(remembered().map(({ normalizedText }) => normalizedText), ["Rent goes up"]);
});

test("the Telegram adapter knows the bot's own id without a request", () => {
  const telegram = new FakeTelegram();
  const provider = createTelegramProvider({
    config: { botToken: fakeToken },
    cursorStore: { read: () => null, write: () => undefined },
    fetch: telegram.fetch,
  });
  assert.equal(provider.botId, String(fakeBot.id));
});

test("skips what the bot heard live", async () => {
  const { attach, deps } = bench();
  deps.memory.save(scope, {
    messageId: "9000",
    text: "Rent goes up",
    sentAt: "2025-03-01T08:00:00.000Z",
    authorId: "100",
    authorName: "Owner of today",
  });
  assert.match(await attach(exportOf([rent])), /^Imported 0, skipped 1\./);
});

test("exports of two chats do not hide each other's messages", async () => {
  // A group and the supergroup it became both number their messages from 1.
  const { attach, remembered } = bench();
  await attach(exportOf([rent]));
  const later = { ...rent, date: "2025-06-01T10:00:00", text: "Rent went up" };
  assert.match(await attach(exportOf([later], { id: 43 })), /^Imported 1, skipped 0\./);
  assert.equal(remembered().length, 2);
});

test("explains a file that is no export of one chat", async () => {
  const { attach, remembered } = bench();
  const notExports = [
    "",
    "not json",
    "null",
    "[]",
    "{}",
    '{"messages":{}}',
    '{"messages":["hello"]}',
    '{"messages":[{"role":"user","text":"hi"}]}',
  ];
  for (const content of notExports) {
    assert.match(await attach(content), /^result\.json is not a Telegram Desktop export/, content);
  }
  const account = JSON.stringify({ chats: { list: [{ id: 1, messages: [rent] }] } });
  assert.match(await attach(account), /whole account.*one chat/i);
  assert.match(await attach(exportOf([])), /^Imported 0, skipped 0\./);
  assert.deepEqual(remembered(), []);
});

test("shows a file name as one short plain line", async () => {
  const { attach } = bench();
  const reply = await attach("{}", {
    attachment: { reference: "file", originalName: `a\nb\u202e${"x".repeat(500)}.json` },
  });
  assert.match(reply, /^a b ?x+… is not a Telegram Desktop export/);
  assert.ok(reply.length < 500);
});

test("refuses a file that Telegram will not hand over, before asking for it", async () => {
  const { attach, downloads } = bench();
  const reply = await attach(exportOf([rent]), {
    attachment: {
      reference: "file",
      originalName: "result.json",
      byteLength: 20 * 1024 * 1024 + 1,
    },
  });
  assert.match(reply, /20 MB/);
  assert.match(reply, /shorter period/i);
  assert.equal(downloads(), 0);
});

test("tries a download again and explains one that fails for good", async () => {
  const { attach, provider, remembered } = bench();
  let tries = 0;
  const works = provider.downloadAttachment.bind(provider);
  provider.downloadAttachment = () => {
    tries += 1;
    return tries === 1 ? Promise.reject(new Error("network down")) : works();
  };
  assert.match(await attach(exportOf([rent])), /^Imported 1/);

  provider.downloadAttachment = () => Promise.reject(new Error("network down"));
  assert.match(await attach(exportOf([rent])), /could not fetch result\.json.*again/i);
  provider.downloadAttachment = () =>
    Promise.reject(new DeliveryError("file is too big", { retryable: false }));
  assert.match(await attach(exportOf([rent])), /could not fetch result\.json.*20 MB/i);
  assert.equal(remembered().length, 1);
});

test("asks for permission before it fetches the file, and needs a real grant", async () => {
  const { attach, deps, downloads, remembered } = bench();
  assert.match(await attach(exportOf([rent]), { senderId: "222" }), /import is not permitted/i);
  assert.equal(downloads(), 0);
  const forged = { person: deps.people.identify("100"), capability: "import" };
  await assert.rejects(
    importHistory(forged as never, { reference: "file" }, {
      memory: deps.memory,
      scope,
      timeZone: "Europe/Kyiv",
      provider: deps.provider,
    }),
    MissingGrantError,
  );
  assert.deepEqual(remembered(), []);
});

test("an export nobody asked to import stays outside the memory", async () => {
  const { attach, deps, provider, remembered } = bench();
  deps.chats.activate(family);
  await attach(exportOf([rent]), { senderId: "222" });
  provider.receive(
    inboundFor("document", {
      workspace: family,
      chatType: "shared",
      addressed: false,
      attachment: { reference: "file", originalName: "result.json" },
    }),
  );
  await runAssistantOnce(deps);
  assert.deepEqual(remembered(), []);
  assert.deepEqual(provider.sent, []);
});

test("a forwarded export is not a request to import it", async () => {
  const { attach, downloads } = bench();
  assert.match(await attach(exportOf([rent]), { forwarded: true }), /forwarded/);
  assert.equal(downloads(), 0);
});

test("takes other documents as before, whatever their caption says", async () => {
  const { attach, remembered } = bench();
  const note = { reference: "file", originalName: "notes.md" };
  assert.match(await attach("# Import duties", { attachment: note }), /Captured/i);
  assert.equal(remembered().length, 1);
  const page = { reference: "file", originalName: "messages.html" };
  assert.match(await attach("<html>", { attachment: page }), /^messages\.html is not a Telegram/);
});

test("a store that is locked in the middle leaves whole batches and a later try finishes", async () => {
  const { attach, deps, remembered } = bench();
  const messages = Array.from({ length: 1_200 }, (_, index) => ({
    ...rent,
    id: index,
    text: `message ${String(index)}`,
  }));
  const { memory } = deps;
  let batches = 0;
  deps.memory = {
    ...memory,
    importMessages: (chat, inputs) => {
      batches += 1;
      if (batches === 2) {
        throw Object.assign(new Error("database is locked"), {
          code: "ERR_SQLITE_ERROR",
          errcode: 5,
        });
      }
      return memory.importMessages(chat, inputs);
    },
  };
  // The assistant tries such a request again later.
  await assert.rejects(attach(exportOf(messages)), /locked/);
  const kept = remembered().length;
  assert.ok(kept > 0 && kept < messages.length);
  assert.match(
    await attach(exportOf(messages)),
    new RegExp(`^Imported ${String(1_200 - kept)}, skipped ${String(kept)}\\.`),
  );
  assert.equal(remembered().length, 1_200);
});

test("imports 20,000 messages while the assistant keeps capturing", async (context) => {
  const { attach, deps, provider } = bench();
  deps.chats.activate(family);
  const messages = Array.from({ length: 20_000 }, (_, index) => ({
    ...rent,
    id: index,
    date_unixtime: String(1_600_000_000 + index * 60),
    text: `message ${String(index)} about the food budget and the plan for the week`,
  }));
  const content = exportOf(messages);

  const started = performance.now();
  let isImporting = true;
  const importing = attach(content).finally(() => {
    isImporting = false;
  });
  let heard = 0;
  let longest = 0;
  while (isImporting) {
    const asked = performance.now();
    heard += 1;
    provider.receive(
      inboundFor("text", {
        workspace: family,
        chatType: "shared",
        addressed: false,
        messageId: `live-${String(heard)}`,
        cursor: `live-${String(heard)}`,
        text: `heard ${String(heard)}`,
      }),
    );
    await runAssistantOnce(deps);
    longest = Math.max(longest, performance.now() - asked);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const reply = await importing;
  const seconds = (performance.now() - started) / 1_000;
  context.diagnostic(
    `20,000 messages in ${seconds.toFixed(1)} s; ${String(heard)} messages captured meanwhile, the slowest in ${longest.toFixed(0)} ms`,
  );
  assert.match(reply, /^Imported 20000, skipped 0\./);
  assert.ok(heard > 5, `only ${String(heard)} messages were captured during the import`);
  const database = new DatabaseSync(join(deps.dataRoot, "knowledge.sqlite"), { readOnly: true });
  try {
    const count = database.prepare(
      "SELECT COUNT(*) AS count FROM message_sources WHERE origin = ? AND chat_id = '-500'",
    );
    assert.equal(count.get("live")?.count, heard);
    assert.equal(count.get("import")?.count, 20_000);
  } finally {
    database.close();
  }
});
