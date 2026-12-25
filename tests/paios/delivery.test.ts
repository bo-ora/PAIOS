import * as assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { openKnowledgeDatabase } from "../../src/paios/knowledge/database.js";
import {
  isStorageFailure,
  storageFailureReason,
} from "../../src/paios/knowledge/storage-failure.js";
import { createLogger, type LogEvent } from "../../src/paios/logging.js";
import { DeliveryError } from "../../src/paios/telegram/messaging.js";
import {
  createRequestQueue,
  type RequestWork,
} from "../../src/paios/telegram/request-queue.js";
import { backoffSeconds, withRetry } from "../../src/paios/telegram/retry.js";
import { splitReply } from "../../src/paios/telegram/split-reply.js";
import { createSpool } from "../../src/paios/telegram/spool.js";
import { createTelegramProvider } from "../../src/paios/telegram/telegram-provider.js";
import { FakeTelegram, fakeToken } from "./fake-telegram.js";
import { inboundFor, jsonResponse, memoryCursorStore } from "./telegram-fakes.js";

function temporaryRoot(): string {
  return mkdtempSync(join(tmpdir(), "paios-delivery-"));
}

// ---- Splitting ----

test("a short reply is one part, and one of the exact limit too", () => {
  assert.deepEqual(splitReply("hello", 10), ["hello"]);
  assert.deepEqual(splitReply("x".repeat(10), 10), ["x".repeat(10)]);
});

test("a long reply is split at a line break, else at a space, else anywhere", () => {
  assert.deepEqual(splitReply("one two\nthree four", 12), ["one two", "three four"]);
  assert.deepEqual(splitReply("one two three", 9), ["one two", "three"]);
  assert.deepEqual(splitReply("abcdefghij", 4), ["abcd", "efgh", "ij"]);
});

test("no part is over the limit or empty, and only white space is dropped", () => {
  const text = Array.from({ length: 900 }, (_, i) => `word${i}${i % 40 === 0 ? "\n\n" : ""}`).join(" ");
  const parts = splitReply(text, 100);
  assert.ok(parts.every((part) => part.length <= 100 && part.trim().length > 0));
  assert.equal(parts.join("").replace(/\s/g, ""), text.replace(/\s/g, ""));
});

test("an emoji is never cut in half", () => {
  const parts = splitReply("👁".repeat(5), 3);
  assert.deepEqual(parts, ["👁", "👁", "👁", "👁", "👁"]);
});

// ---- Retrying ----

function pauses(): { waited: number[]; sleep: (ms: number) => Promise<void> } {
  const waited: number[] = [];
  return {
    waited,
    sleep: (ms) => {
      waited.push(ms);
      return Promise.resolve();
    },
  };
}

function failingTimes(times: number, error: Error): () => Promise<string> {
  let left = times;
  return () => (left-- > 0 ? Promise.reject(error) : Promise.resolve("done"));
}

test("waiting doubles and stops growing at a minute", () => {
  assert.deepEqual([1, 2, 3, 6, 7, 50].map(backoffSeconds), [1, 2, 4, 32, 60, 60]);
});

test("a temporary failure is tried again with growing pauses", async () => {
  const { waited, sleep } = pauses();
  const result = await withRetry(failingTimes(3, new Error("network down")), { sleep });
  assert.equal(result, "done");
  assert.deepEqual(waited, [1_000, 2_000, 4_000]);
});

test("the pause the server asks for is respected", async () => {
  const { waited, sleep } = pauses();
  const error = new DeliveryError("slow down", { retryable: true, retryAfterSeconds: 17 });
  await withRetry(failingTimes(1, error), { sleep });
  assert.deepEqual(waited, [17_000]);
});

test("a permanent failure is not tried again, and a temporary one not for ever", async () => {
  const { waited, sleep } = pauses();
  const permanent = new DeliveryError("blocked", { retryable: false });
  await assert.rejects(withRetry(failingTimes(9, permanent), { sleep }), permanent);
  assert.deepEqual(waited, []);
  await assert.rejects(withRetry(failingTimes(99, new Error("down")), { sleep }), /down/);
  assert.equal(waited.length, 4);
});

test("a stop ends the retrying", async () => {
  const stop = new AbortController();
  const sleep = (): Promise<void> => {
    stop.abort();
    return Promise.resolve();
  };
  let calls = 0;
  const operation = (): Promise<never> => {
    calls += 1;
    return Promise.reject(new Error("down"));
  };
  await assert.rejects(withRetry(operation, { sleep, signal: stop.signal }), /down/);
  assert.equal(calls, 1);
});

// ---- The adapter tells failures apart ----

async function sendingFails(status: number, body: unknown): Promise<DeliveryError> {
  const provider = createTelegramProvider({
    config: { botToken: fakeToken },
    cursorStore: memoryCursorStore(),
    fetch: () => Promise.resolve(jsonResponse(body, { ok: false, status })),
  });
  try {
    await provider.sendReply({
      workspace: { channel: "telegram", chatId: "1" },
      text: "hello",
    });
  } catch (error) {
    assert.ok(error instanceof DeliveryError);
    assert.ok(!error.message.includes(fakeToken));
    return error;
  }
  return assert.fail("sending did not fail");
}

test("too many requests and server errors are temporary, refusals are not", async () => {
  const limited = await sendingFails(429, { ok: false, parameters: { retry_after: 9 } });
  assert.deepEqual([limited.retryable, limited.retryAfterSeconds], [true, 9]);
  const server = await sendingFails(502, null);
  assert.deepEqual([server.retryable, server.retryAfterSeconds], [true, undefined]);
  // Another poller holds the bot; it may go away.
  assert.equal((await sendingFails(409, {})).retryable, true);
  for (const status of [400, 401, 403, 404]) {
    assert.equal((await sendingFails(status, {})).retryable, false, String(status));
  }
});

test("a stop ends a waiting poll", async () => {
  const stop = new AbortController();
  const provider = createTelegramProvider({
    config: { botToken: fakeToken },
    cursorStore: memoryCursorStore(),
    fetch: (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  });
  const poll = provider.poll(25, stop.signal);
  stop.abort();
  await assert.rejects(poll, /aborted/);
});

test("the fake Bot API refuses a message over the limit, as the real one does", async () => {
  const telegram = new FakeTelegram();
  const provider = createTelegramProvider({
    config: { botToken: fakeToken },
    cursorStore: memoryCursorStore(),
    fetch: telegram.fetch,
  });
  const workspace = { channel: "telegram", chatId: "1" } as const;
  await provider.sendReply({ workspace, text: "x".repeat(provider.maxReplyLength) });
  await assert.rejects(
    provider.sendReply({ workspace, text: "x".repeat(provider.maxReplyLength + 1) }),
    /400/,
  );
});

// ---- The spool ----

test("the spool gives updates back in order after a restart", () => {
  const root = temporaryRoot();
  const spool = createSpool(root);
  const updates = ["9", "10", "11"].map((cursor) =>
    inboundFor("text", { text: `message ${cursor}`, cursor }),
  );
  spool.put(updates[1]!);
  spool.put(updates[0]!);
  spool.put(updates[2]!);
  spool.put(updates[2]!);
  const reopened = createSpool(root);
  assert.equal(reopened.size(), 3);
  assert.deepEqual(reopened.next(), updates[0]);
  assert.deepEqual(reopened.next(), updates[0]);
  reopened.remove(updates[0]!);
  assert.deepEqual(reopened.next(), updates[1]);
});

test("spooled messages are readable by their owner only", () => {
  const root = temporaryRoot();
  createSpool(root).put(inboundFor("text", { text: "private" }));
  const folder = join(root, "telegram", "spool");
  const [file] = readdirSync(folder);
  assert.equal(statSync(folder).mode & 0o777, 0o700);
  assert.equal(statSync(join(folder, file!)).mode & 0o777, 0o600);
});

test("a file that cannot be read is set aside and does not block the rest", () => {
  const root = temporaryRoot();
  const folder = join(root, "telegram", "spool");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "00000000000000000001.json"), "{broken");
  const spool = createSpool(root);
  const update = inboundFor("text", { text: "good", cursor: "2" });
  spool.put(update);
  assert.deepEqual(spool.next(), update);
  assert.deepEqual([spool.size(), spool.asideCount()], [1, 1]);
});

test("an update set aside leaves the queue but is kept", () => {
  const root = temporaryRoot();
  const spool = createSpool(root);
  const update = inboundFor("text", { text: "odd" });
  spool.put(update);
  spool.setAside(update);
  assert.deepEqual([spool.next(), spool.size(), spool.asideCount()], [undefined, 0, 1]);
});

// ---- The request table ----

function work(messageId: string, chatId = "-500"): RequestWork {
  return {
    kind: "message",
    message: inboundFor("text", {
      text: "secret words",
      messageId,
      cursor: messageId,
      workspace: { channel: "telegram", chatId },
    }),
  };
}

test("requests wait per chat in order and survive a restart", () => {
  const root = temporaryRoot();
  const queue = createRequestQueue(root);
  queue.add(work("1"));
  queue.add(work("2", "-600"));
  queue.add(work("3"));
  queue.add({ kind: "transcription", recordId: "r1", workspace: { channel: "telegram", chatId: "-500" } });
  const reopened = createRequestQueue(root);
  assert.deepEqual(reopened.lanes(), ["telegram:-500", "telegram:-600", "transcription"]);
  const first = reopened.next("telegram:-500");
  assert.deepEqual(first?.work, work("1"));
  reopened.finish(first.id);
  assert.deepEqual(reopened.next("telegram:-500")?.work, work("3"));
});

test("a finished request is not taken twice and keeps none of the message", () => {
  const root = temporaryRoot();
  const queue = createRequestQueue(root);
  queue.add(work("1"));
  const request = queue.next("telegram:-500")!;
  queue.saveReply(request.id, { text: "secret answer" }, "handled");
  queue.finish(request.id);
  queue.add(work("1"));
  assert.equal(queue.next("telegram:-500"), undefined);
  const { database, close } = openKnowledgeDatabase(root);
  const rows = JSON.stringify(database.prepare("SELECT * FROM assistant_requests").all());
  close();
  assert.ok(!rows.includes("secret"));
});

test("a request remembers its reply and how much of it was sent", () => {
  const root = temporaryRoot();
  const queue = createRequestQueue(root);
  queue.add(work("1"));
  const { id } = queue.next("telegram:-500")!;
  queue.saveReply(
    id,
    { text: "long answer", actions: [{ label: "View", payload: "view:x" }] },
    "error",
  );
  queue.saveSentParts(id, 2);
  const request = createRequestQueue(root).next("telegram:-500");
  assert.deepEqual(request?.reply, {
    text: "long answer",
    actions: [{ label: "View", payload: "view:x" }],
  });
  assert.equal(request.sentParts, 2);
  // What came of the work waits with the reply, and is no part of it.
  assert.equal(request.outcome, "error");

  // A reply that an older version saved says nothing of it.
  const { database, close } = openKnowledgeDatabase(root);
  database
    .prepare("UPDATE assistant_requests SET reply_json = ? WHERE id = ?")
    .run(JSON.stringify({ text: "an old answer" }), id);
  close();
  const old = createRequestQueue(root).next("telegram:-500");
  assert.deepEqual(old?.reply, { text: "an old answer" });
  assert.equal(old.outcome, undefined);
});

test("waiting requests follow a chat to its new id", () => {
  const root = temporaryRoot();
  const queue = createRequestQueue(root);
  queue.add(work("1"));
  queue.moveChat({ channel: "telegram", chatId: "-500" }, "-100500");
  assert.deepEqual(queue.lanes(), ["telegram:-100500"]);
  assert.deepEqual(queue.next("telegram:-100500")?.work, work("1", "-100500"));
});

// ---- Storage failures ----

test("a locked store is a storage failure, a wrong statement is not", () => {
  const root = temporaryRoot();
  openKnowledgeDatabase(root).close();
  const path = join(root, "knowledge.sqlite");
  const holder = new DatabaseSync(path);
  holder.exec("BEGIN EXCLUSIVE");
  const other = new DatabaseSync(path, { timeout: 0 });
  const failure = (sql: string): unknown => {
    try {
      other.exec(sql);
    } catch (error) {
      return error;
    }
    return undefined;
  };
  const locked = failure("DELETE FROM chats");
  assert.ok(isStorageFailure(locked));
  assert.equal(storageFailureReason(locked), "database is locked");
  assert.equal(isStorageFailure(failure("NOT SQL")), false);
  assert.equal(isStorageFailure(new Error("database is locked")), false);
  assert.ok(isStorageFailure(Object.assign(new Error("full"), { code: "ENOSPC" })));
  holder.close();
  other.close();
});

// ---- The log ----

test("a log line is structured, dated, and free of secrets", () => {
  const lines: string[] = [];
  const log = createLogger({
    write: (line) => lines.push(line),
    secrets: ["hunter2-hunter2"],
    now: () => new Date("2026-12-01T09:00:00.000Z"),
  });
  // In two pieces: no tracked file may hold what looks like a token.
  const token = ["123456789", "AAbbCCddEEffGGhhIIjjKKllMMnnOOppQQr"].join(":");
  log({
    event: "message",
    workspace: "telegram:-500",
    outcome: "error",
    reason: `call to bot${token} with hunter2-hunter2`,
  });
  assert.equal(lines.length, 1);
  assert.ok((lines[0] ?? "").endsWith("\n"));
  assert.deepEqual(JSON.parse(lines[0] ?? ""), {
    time: "2026-12-01T09:00:00.000Z",
    event: "message",
    workspace: "telegram:-500",
    outcome: "error",
    reason: "call to bot[redacted] with [redacted]",
  });
});

test("the log drops every field it does not know", () => {
  const lines: string[] = [];
  const log = createLogger({ write: (line) => lines.push(line) });
  log({ event: "message", outcome: "handled", text: "private words" } as LogEvent);
  assert.ok(!lines[0]?.includes("private"));
});
