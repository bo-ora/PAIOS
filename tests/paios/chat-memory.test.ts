import * as assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, test } from "node:test";

import {
  createKnowledgeBackup,
  restoreKnowledgeBackup,
} from "../../src/paios/knowledge/backup.js";
import {
  ChatScope,
  createChatMemory,
  MissingChatIdentityError,
  type ChatMemory,
} from "../../src/paios/knowledge/chat-memory.js";
import { listProcessingAttempts } from "../../src/paios/knowledge/processing-attempts.js";
import {
  addNote,
  getRecord,
  searchRecords,
} from "../../src/paios/knowledge/records.js";
import { createPeople } from "../../src/paios/people/people.js";
import {
  processMessage,
  type AssistantDeps,
} from "../../src/paios/telegram/assistant.js";
import { createChatRegistry } from "../../src/paios/telegram/chat-registry.js";
import { captureMessage } from "../../src/paios/telegram/capture.js";
import { chatMemoryContract } from "./chat-memory-contract.js";
import { onlyLocal } from "./model-fakes.js";
import { schemaVersionFour } from "./schema-v4.js";
import {
  downloadProvider,
  FakeAssistantProvider,
  fakeAudioOptions,
  fakeSynthesis,
  inboundFor,
  inlineTranscription,
  wavBytes,
} from "./telegram-fakes.js";
import { unscopedReadImports } from "./unscoped-read-imports.js";

const temporaryRoots: string[] = [];

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "paios-chat-memory-test-"));
  temporaryRoots.push(root);
  return root;
}

afterEach(() => {
  for (const root of temporaryRoots) {
    rmSync(root, { recursive: true, force: true });
  }
  temporaryRoots.length = 0;
});

const familyWorkspace = { channel: "telegram", chatId: "-500" } as const;
const family = ChatScope.of(familyWorkspace);
const owner = ChatScope.of(
  { channel: "telegram", chatId: "100" },
  { ownerLibrary: true },
);

for (const clause of chatMemoryContract) {
  test(`chat memory contract: the SQLite store ${clause.claim}`, () => {
    const root = temporaryRoot();
    clause.check(() => createChatMemory(root));
  });
}

test("the contract catches a store that leaks between chats", () => {
  const root = temporaryRoot();
  const leaky = (): ChatMemory => {
    const sealed = createChatMemory(root);
    return {
      save: (scope, input) => sealed.save(scope, input),
      importMessages: (scope, inputs) => sealed.importMessages(scope, inputs),
      setRole: (scope, id, role) => sealed.setRole(scope, id, role),
      edit: (scope, input) => sealed.edit(scope, input),
      get: (scope, id) => sealed.get(scope, id),
      list: (scope, filter) => sealed.list(scope, filter),
      search: (scope, query) => [
        ...sealed.search(scope, query),
        ...sealed.search(family, query),
      ],
      neighbours: (scope, id, count) => sealed.neighbours(scope, id, count),
      between: (scope, range, types) => sealed.between(scope, range, types),
    };
  };
  const clause = chatMemoryContract.find((c) => c.claim.includes("across"));
  assert.throws(() => clause?.check(leaky), assert.AssertionError);
});

test("a scope needs a channel and a chat id", () => {
  for (const workspace of [
    undefined,
    {},
    { channel: "telegram" },
    { channel: "telegram", chatId: "" },
    { channel: "telegram", chatId: "  " },
    { channel: "", chatId: "1" },
    { channel: "telegram", chatId: "1", threadId: "" },
  ]) {
    assert.throws(
      () => ChatScope.of(workspace as unknown as typeof familyWorkspace),
      MissingChatIdentityError,
    );
  }
});

test("a request without a chat is refused before the store is opened", () => {
  const root = join(temporaryRoot(), "never-created");
  assert.throws(
    () =>
      createChatMemory(root).search(undefined as unknown as ChatScope, '"a"'),
    MissingChatIdentityError,
  );
  assert.equal(existsSync(root), false);
});

test("the owner library is visible in the owner's private chat only", () => {
  const root = temporaryRoot();
  const note = addNote(root, { content: "the router password is hunter2" });
  const memory = createChatMemory(root);
  assert.equal(memory.search(owner, '"router"').length, 1);
  assert.equal(memory.get(owner, note.id)?.message, null);
  assert.equal(memory.list(owner).length, 1);
  assert.equal(memory.search(family, '"router"').length, 0);
  assert.equal(memory.get(family, note.id), null);
  assert.equal(memory.list(family).length, 0);
});

test("a chat record cannot fall into the owner library", () => {
  const root = temporaryRoot();
  assert.throws(
    () =>
      addNote(
        root,
        { content: "no message id" },
        {
          adapter: "telegram-note",
          externalReference: { channel: "telegram", chatId: "-500" },
        },
      ),
    /message identity/,
  );
  assert.equal(createChatMemory(root).list(owner).length, 0);
});

test("memory rejects empty text, bad times, and broken queries", () => {
  const memory = createChatMemory(temporaryRoot());
  const input = { messageId: "1", text: "hello", sentAt: "2026-12-01T10:00:00Z" };
  assert.throws(() => memory.save(family, { ...input, text: "  " }), /empty/);
  assert.throws(() => memory.save(family, { ...input, sentAt: "soon" }), /time/);
  assert.throws(() => memory.save(family, { ...input, messageId: "" }), /message id/);
  assert.throws(() => memory.search(family, "  "), /empty/);
  assert.throws(() => memory.search(family, '"unbalanced'), /Invalid search query/);
  assert.equal(memory.list(family).length, 0);
});

test("the same content captured in two chats is stored in both", async () => {
  const root = temporaryRoot();
  const audio = fakeAudioOptions(root, "remember the umbrella");
  const cases = [
    { message: inboundFor("text", { text: "ok, booked" }), bytes: new Uint8Array() },
    {
      message: inboundFor("document", {
        messageId: "56",
        attachment: { reference: "d", originalName: "plan.md" },
      }),
      bytes: Buffer.from("# Plan\n"),
    },
    {
      message: inboundFor("voice", {
        messageId: "57",
        attachment: { reference: "v" },
      }),
      bytes: wavBytes(),
    },
  ];
  for (const { message, bytes } of cases) {
    const deps = {
      dataRoot: root,
      tempRoot: join(root, "tmp"),
      provider: downloadProvider(bytes),
      transcription: inlineTranscription(root, audio),
    };
    const first = await captureMessage(message, deps);
    const second = await captureMessage(
      { ...message, workspace: familyWorkspace },
      deps,
    );
    assert.equal(first.status, "captured", message.kind);
    assert.equal(second.status, "captured", message.kind);
    assert.notEqual(first.recordId, second.recordId);
    const memory = createChatMemory(root);
    assert.equal(memory.get(family, first.recordId ?? ""), null);
    assert.equal(memory.get(family, second.recordId ?? "")?.state, "ready");
  }
});

test("the same words sent twice in one chat are two memories", async () => {
  const root = temporaryRoot();
  const deps = {
    dataRoot: root,
    tempRoot: join(root, "tmp"),
    provider: downloadProvider(new Uint8Array()),
  };
  const first = await captureMessage(inboundFor("text", { text: "ok" }), deps);
  const second = await captureMessage(
    inboundFor("text", { text: "ok", messageId: "56" }),
    deps,
  );
  assert.equal(second.status, "captured");
  assert.notEqual(first.recordId, second.recordId);
});

test("capture stores who sent a message and when", async () => {
  const root = temporaryRoot();
  const result = await captureMessage(inboundFor("text", { text: "hello" }), {
    dataRoot: root,
    tempRoot: join(root, "tmp"),
    provider: downloadProvider(new Uint8Array()),
  });
  const message = createChatMemory(root).get(owner, result.recordId ?? "")?.message;
  assert.equal(message?.authorId, "100");
  assert.equal(message.sentAt, "2026-06-23T00:00:00.000Z");
});

test("no command or button reaches a record of another chat", async () => {
  const root = temporaryRoot();
  const memory = createChatMemory(root);
  const secret = memory.save(owner, {
    messageId: "1",
    text: "the surprise gift is a telescope",
    sentAt: "2026-12-01T10:00:00.000Z",
  }).record;
  const library = addNote(root, { content: "the telescope costs 900" });
  const { provider: synthesis, requests } = fakeSynthesis("leaked");
  const deps: AssistantDeps = {
    dataRoot: root,
    tempRoot: join(root, "tmp"),
    provider: new FakeAssistantProvider([]),
    models: onlyLocal(synthesis),
    memory,
    people: createPeople(root, { ownerId: "100" }),
    chats: createChatRegistry(root),
  };
  const say = async (text: string): Promise<string> =>
    (
      await processMessage(
        inboundFor("text", { text, workspace: familyWorkspace }),
        deps,
      )
    ).text;
  const tap = async (payload: string): Promise<string> =>
    (
      await processMessage(
        inboundFor("callback", {
          workspace: familyWorkspace,
          callback: { payload, callbackId: "cb" },
        }),
        deps,
      )
    ).text;

  const unknown = "00000000-0000-4000-8000-000000000000";
  for (const id of [secret.id, library.id]) {
    // Another chat's id answers exactly as an id that does not exist.
    for (const [read, prefix] of [
      [say, "/show "],
      [say, "/summarize "],
      [tap, "view:"],
      [tap, "sum:"],
    ] as const) {
      const foreign = await read(`${prefix}${id}`);
      const missing = await read(`${prefix}${unknown}`);
      assert.equal(foreign.replace(id, unknown), missing, prefix);
    }
  }
  assert.match(await say("/ask what is the telescope"), /couldn't find/);
  assert.match(await say("summarize my recent notes"), /couldn't find/);
  assert.match(await say("recent"), /didn't find/);
  assert.equal(requests.length, 0);
});

test("without an owner id no chat sees the owner library", async () => {
  const root = temporaryRoot();
  const note = addNote(root, { content: "library only" });
  const reply = await processMessage(
    inboundFor("text", { text: `/show ${note.id}` }),
    {
      dataRoot: root,
      tempRoot: join(root, "tmp"),
      provider: new FakeAssistantProvider([]),
      models: onlyLocal(fakeSynthesis("unused").provider),
      memory: createChatMemory(root),
      chats: createChatRegistry(root),
      people: createPeople(root),
    },
  );
  assert.match(reply.text, /not found/i);
});

test("reading a long period takes far less time than storing it", () => {
  const memory = createChatMemory(temporaryRoot());
  const scope = ChatScope.of(familyWorkspace);
  const timeOf = (run: () => unknown): number => {
    const start = performance.now();
    run();
    return performance.now() - start;
  };
  const count = 4_000;
  // Compared with each other, so that a slow machine changes nothing.
  const storing = timeOf(() =>
    memory.importMessages(
      scope,
      Array.from({ length: count }, (_, index) => ({
        messageId: String(index),
        text: `message ${index}`,
        sentAt: new Date(1_600_000_000_000 + index * 1_000).toISOString(),
      })),
    ),
  );
  const range = { since: "2000-01-01T00:00:00.000Z", until: "2100-01-01T00:00:00.000Z" };
  const reading = Math.min(
    ...[1, 2, 3].map(() =>
      timeOf(() => {
        assert.equal(memory.between(scope, range).length, count);
      }),
    ),
  );
  assert.ok(reading < storing / 8, `${reading} ms against ${storing} ms`);
});

test("a storage failure during ask is not reported as an empty chat", async () => {
  const root = temporaryRoot();
  const memory = createChatMemory(root);
  await assert.rejects(
    processMessage(inboundFor("text", { text: "/ask about the budget" }), {
      dataRoot: root,
      tempRoot: join(root, "tmp"),
      provider: new FakeAssistantProvider([]),
      models: onlyLocal(fakeSynthesis("unused").provider),
      memory: {
        save: (scope, input) => memory.save(scope, input),
        importMessages: (scope, inputs) => memory.importMessages(scope, inputs),
        get: (scope, id) => memory.get(scope, id),
        list: (scope, filter) => memory.list(scope, filter),
        search: () => {
          throw new Error("disk failure");
        },
        edit: (scope, input) => memory.edit(scope, input),
        neighbours: (scope, id, count) => memory.neighbours(scope, id, count),
        setRole: (scope, id, role) => memory.setRole(scope, id, role),
        between: (scope, range, types) => memory.between(scope, range, types),
      },
      chats: createChatRegistry(root),
      people: createPeople(root),
    }),
    /disk failure/,
  );
});

test("a Ukrainian question finds a Ukrainian message", async () => {
  const root = temporaryRoot();
  const memory = createChatMemory(root);
  const saved = memory.save(owner, {
    messageId: "1",
    text: "Бюджет на їжу 600 на місяць",
    sentAt: "2026-12-01T10:00:00.000Z",
  });
  const { provider: synthesis, requests } = fakeSynthesis("600");
  await processMessage(inboundFor("text", { text: "/ask який бюджет на їжу?" }), {
    dataRoot: root,
    tempRoot: join(root, "tmp"),
    provider: new FakeAssistantProvider([]),
    models: onlyLocal(synthesis),
    memory,
    chats: createChatRegistry(root),
    people: createPeople(root),
  });
  assert.deepEqual(
    requests[0]?.records.map((record) => record.recordId),
    [saved.record.id],
  );
});

test("nothing said in one chat reaches a reply or a model through a request in another", async () => {
  const root = temporaryRoot();
  const memory = createChatMemory(root);
  const other = { channel: "telegram", chatId: "-900" } as const;
  const secret = "behind the quince barrel";
  const save = (scope: ChatScope, messageId: string, text: string): string =>
    memory.save(scope, { messageId, text, sentAt: "2026-12-01T08:00:00.000Z" }).record.id;
  const secretId = save(ChatScope.of(other), "1", `the telescope is hidden ${secret}`);
  // So that every request finds something, and a model is asked.
  save(family, "2", "we saw a telescope in the shop");

  const given: string[] = [];
  const { provider: fake } = fakeSynthesis("an answer", (text, { properties }): Record<string, string> => {
    if ("request" in properties) {
      return { request: text.includes("report") ? "reports" : "ask" };
    }
    return "heading1" in properties
      ? { holds: "yes", title: "A report", heading1: "Found", details1: "See the note", notes1: "1" }
      : text.includes("everything")
        ? { form: "report", scope: "everything" }
        : { form: "report", scope: "topic", topic: "telescope" };
  });
  const noted =
    <Asked, Result>(ask: (request: Asked) => Promise<Result>) =>
    (request: Asked): Promise<Result> => {
      given.push(JSON.stringify(request));
      return ask(request);
    };
  const deps: AssistantDeps = {
    dataRoot: root,
    tempRoot: join(root, "tmp"),
    provider: new FakeAssistantProvider([]),
    models: onlyLocal({
      structure: noted((request) => fake.structure(request)),
      synthesize: noted((request) => fake.synthesize(request)),
      summarize: noted((request) => fake.summarize(request)),
      converse: noted((request) => fake.converse(request)),
    }),
    memory,
    people: createPeople(root, { ownerId: "100" }),
    chats: createChatRegistry(root),
    timeZone: "UTC",
  };
  const requests = [
    "/ask where is the telescope",
    "where is the telescope?",
    "recent",
    `/show ${secretId}`,
    `/summarize ${secretId}`,
    "summarize today",
    "summarize my recent notes",
    "make a report on the telescope",
    "make a report on everything",
  ];
  /** The requests whose reply, or whose questions to a model, hold the secret. */
  const revealing = async (workspace: { channel: "telegram"; chatId: string }): Promise<string[]> => {
    const found: string[] = [];
    for (const [index, text] of requests.entries()) {
      given.length = 0;
      const reply = JSON.stringify(
        await processMessage(
          inboundFor("text", {
            messageId: `${workspace.chatId}/${String(index)}`,
            workspace,
            chatType: "shared",
            text,
            timestamp: "2026-12-01T10:00:00.000Z",
          }),
          deps,
        ),
      );
      // A request that names the record may have its id repeated.
      const marks = text.includes(secretId) ? [secret] : [secret, secretId];
      if ([reply, ...given].some((words) => marks.some((mark) => words.includes(mark)))) {
        found.push(text);
      }
    }
    return found;
  };
  assert.deepEqual(await revealing(familyWorkspace), []);
  // The same requests do reveal it where it was said, so they can tell a leak.
  assert.deepEqual(await revealing(other), requests);
});

test("no module outside knowledge/ and cli.ts imports searchRecords, listRecords or getRecord", () => {
  assert.deepEqual(unscopedReadImports(join(process.cwd(), "src", "paios")), []);
});

/** What the import check reports for a small source tree with these files. */
function importsFoundIn(files: Record<string, string>): string[] {
  const root = temporaryRoot();
  const tree = {
    "knowledge/records.ts": [
      "export function searchRecords(): void {}",
      "export function listRecords(): void {}",
      "export function getRecord(): void {}",
      "export function addNote(): void {}",
    ].join("\n"),
    ...files,
  };
  for (const [path, source] of Object.entries(tree)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), source);
  }
  return unscopedReadImports(root);
}

const readsInDisguise: [form: string, source: string, found: string][] = [
  ["a named import", 'import { listRecords } from "../knowledge/records.js";', "listRecords"],
  ["an aliased import", 'import { getRecord as g } from "../knowledge/records.js";\ng();', "getRecord"],
  ["a namespace import", 'import * as r from "../knowledge/records.js";\nr.getRecord();', "getRecord"],
  ["a namespace read by key", 'import * as r from "../knowledge/records.js";\nr["getRecord"]();', "getRecord"],
  ["a namespace taken apart", 'import * as r from "../knowledge/records.js";\nconst { searchRecords: s } = r;\ns();', "searchRecords"],
  ["a re-export", 'export { getRecord } from "../knowledge/records.js";', "getRecord"],
  ["a re-export of everything", 'export * from "../knowledge/records.js";', "export *"],
  ["a re-export of everything under one name", 'export * as r from "../knowledge/records.js";', "export *"],
  ["a dynamic import", 'export const r = import("../knowledge/records.js");', "import()"],
  ["an import through a knowledge module", 'import { getRecord } from "../knowledge/barrel.js";\ngetRecord();', "getRecord"],
  ["an import of a name a knowledge module gave it", 'import { find } from "../knowledge/barrel.js";\nfind();', "searchRecords"],
  ["a dynamic import through a knowledge module", 'export const r = import("../knowledge/barrel.js");', "import()"],
];

for (const [form, source, found] of readsInDisguise) {
  test(`the import check reports ${form}`, () => {
    assert.deepEqual(
      importsFoundIn({
        "knowledge/barrel.ts":
          'export * from "./records.js";\nexport { searchRecords as find } from "./records.js";',
        "telegram/reader.ts": source,
      }),
      [`telegram/reader.ts: ${found}`],
    );
  });
}

test("the import check leaves alone what imports no unscoped read", () => {
  assert.deepEqual(
    importsFoundIn({
      "cli.ts": 'import { getRecord } from "./knowledge/records.js";\ngetRecord();',
      "knowledge/inbox.ts": 'import { getRecord } from "./records.js";\ngetRecord();',
      "knowledge/notes.ts": 'export { addNote } from "./records.js";',
      "telegram/local.ts": "export function getRecord(): void {}\ngetRecord();",
      "telegram/neighbour.ts": 'import { getRecord } from "./local.js";\ngetRecord();',
      "telegram/mention.ts":
        '// import { getRecord } from "../knowledge/records.js"\nexport const words = "searchRecords";',
      "telegram/writer.ts":
        'import { addNote } from "../knowledge/records.js";\nimport * as r from "../knowledge/records.js";\naddNote();\nr.addNote();',
      "telegram/notes.ts":
        'export * from "../knowledge/notes.js";\nexport const notes = import("../knowledge/notes.js");',
    }),
    [],
  );
});

test("the import check refuses a tree where an unscoped read is gone", () => {
  assert.throws(
    () => importsFoundIn({ "knowledge/records.ts": "export function getRecord(): void {}" }),
    /exports no searchRecords/,
  );
});

/** A version 4 store as Phases 1 to 3 left it, with its managed files. */
function versionFourStore(root: string): void {
  mkdirSync(join(root, "sources", "notes"), { recursive: true });
  mkdirSync(join(root, "sources", "audio"), { recursive: true });
  const database = new DatabaseSync(join(root, "knowledge.sqlite"));
  try {
    database.exec("PRAGMA foreign_keys = ON;");
    database.exec(schemaVersionFour);
    const insert = database.prepare(`
      INSERT INTO records (
        id, source_type, source_reference, captured_at, state, normalized_text,
        source_adapter, external_reference_json, byte_length, checksum,
        detected_container
      ) VALUES (?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?)
    `);
    const add = (
      id: string,
      type: "note" | "audio",
      text: string,
      adapter: string,
      reference: Record<string, string> | null,
    ): void => {
      const path =
        type === "note" ? `sources/notes/${id}.txt` : `sources/audio/${id}.ogg`;
      writeFileSync(join(root, path), text);
      insert.run(
        id,
        type,
        path,
        "2026-06-24T10:00:00.000Z",
        text,
        adapter,
        reference === null ? null : JSON.stringify(reference),
        Buffer.byteLength(text),
        createHash("sha256").update(text).digest("hex"),
        type === "audio" ? "ogg" : null,
      );
    };
    const chat = (chatId: string, messageId: string): Record<string, string> => ({
      channel: "telegram",
      chatId,
      messageId,
    });
    add("private-1", "note", "private umbrella", "telegram-note", chat("100", "1"));
    add("group-1", "note", "group umbrella", "telegram-note", {
      ...chat("-500", "1"),
      threadId: "7",
    });
    add("cli-1", "note", "terminal umbrella", "cli-note", null);
    add("audio-1", "audio", "spoken umbrella", "telegram-audio", chat("100", "2"));
    // Not written by any known version; it must still stay in its chat.
    add("twin-1", "note", "twin umbrella", "telegram-note", chat("100", "2"));
    const { messageId, ...noMessage } = chat("-500", "x");
    assert.equal(messageId, "x");
    add("orphan-1", "note", "orphan umbrella", "telegram-note", noMessage);
    database
      .prepare(`
        INSERT INTO processing_attempts (
          id, record_id, schema_version, implementation, implementation_version,
          model_filename, model_checksum, language, started_at, completed_at,
          status, exit_status
        ) VALUES ('attempt-1', 'audio-1', 1, 'whisper-cli', '1', 'm', 'c', 'uk',
                  '2026-06-24T10:00:00.000Z', '2026-06-24T10:00:01.000Z',
                  'succeeded', 0)
      `)
      .run();
  } finally {
    database.close();
  }
}

test("a version 4 store migrates with its content, attempts, and backup", async () => {
  const root = join(temporaryRoot(), "store");
  versionFourStore(root);
  const memory = createChatMemory(root);
  const topic = ChatScope.of({ ...familyWorkspace, threadId: "7" });

  const ids = (scope: ChatScope): string[] =>
    memory.search(scope, '"umbrella"').map((hit) => hit.recordId).sort();
  assert.deepEqual(ids(owner), ["audio-1", "cli-1", "private-1", "twin-1"]);
  assert.deepEqual(ids(topic), ["group-1"]);
  assert.deepEqual(ids(family), ["orphan-1"]);

  const privateNote = memory.get(owner, "private-1");
  assert.equal(privateNote?.message?.authorId, "100");
  assert.equal(privateNote.message.sentAt, "2026-06-24T10:00:00.000Z");
  assert.equal(memory.get(topic, "group-1")?.message?.authorId, null);
  assert.equal(getRecord(root, "audio-1")?.provenance.detectedContainer, "ogg");
  assert.equal(listProcessingAttempts(root, "audio-1").length, 1);
  assert.equal(searchRecords(root, '"umbrella"').length, 6);

  // Redelivery after the upgrade is still recognized.
  assert.throws(
    () =>
      addNote(
        root,
        { content: "private umbrella" },
        {
          adapter: "telegram-note",
          externalReference: {
            channel: "telegram",
            chatId: "100",
            messageId: "1",
          },
        },
      ),
    /private-1/,
  );

  memory.save(family, {
    messageId: "9",
    text: "a message without a file",
    sentAt: "2026-12-01T10:00:00.000Z",
  });
  const backup = join(root, "..", "backup");
  const restored = join(root, "..", "restored");
  await createKnowledgeBackup(root, backup);
  assert.equal(restoreKnowledgeBackup(backup, restored).recordCount, 7);
  const after = createChatMemory(restored);
  assert.equal(after.search(family, '"message"').length, 1);
  assert.equal(after.get(owner, "group-1"), null);
  assert.equal(listProcessingAttempts(restored, "audio-1").length, 1);
});

test("a failed migration leaves the version 4 store as it was", () => {
  const root = join(temporaryRoot(), "store");
  versionFourStore(root);
  const path = join(root, "knowledge.sqlite");
  const damage = new DatabaseSync(path);
  damage.exec("PRAGMA foreign_keys = OFF;");
  damage.exec("UPDATE processing_attempts SET record_id = 'gone';");
  damage.close();

  assert.throws(() => createChatMemory(root).list(owner), /migrat/i);

  const database = new DatabaseSync(path, { readOnly: true });
  try {
    assert.deepEqual(
      { ...database.prepare("SELECT version FROM schema_metadata").get() },
      { version: 4 },
    );
    assert.deepEqual(
      { ...database.prepare("SELECT COUNT(*) AS n FROM records").get() },
      { n: 6 },
    );
  } finally {
    database.close();
  }
});

test("a message can turn out to be a request, but only in its own chat", () => {
  const memory = createChatMemory(temporaryRoot());
  const { id } = memory.save(family, {
    messageId: "1",
    text: "tell me the budget",
    sentAt: "2026-12-01T10:00:00.000Z",
  }).record;
  assert.equal(memory.setRole(owner, id, "request"), false);
  assert.equal(memory.search(family, '"budget"').length, 1);
  assert.equal(memory.setRole(family, id, "request"), true);
  assert.equal(memory.search(family, '"budget"').length, 0);
  assert.equal(memory.setRole(family, id, "statement"), true);
  assert.equal(memory.search(family, '"budget"').length, 1);
  assert.equal(memory.setRole(family, "unknown", "request"), false);
});
