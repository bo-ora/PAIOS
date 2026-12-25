import * as assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
  ChatScope,
  createChatMemory,
} from "../../src/paios/knowledge/chat-memory.js";
import { openKnowledgeDatabase } from "../../src/paios/knowledge/database.js";
import { addFile, addNote } from "../../src/paios/knowledge/records.js";
import type { LogEvent } from "../../src/paios/logging.js";
import { createPeople, Grant, type Person } from "../../src/paios/people/people.js";
import {
  createProfileStore,
  maxEntryCharacters,
  maxProfileCharacters,
  type ProfileNote,
  type ProfileStore,
} from "../../src/paios/profiles/entries.js";
import { createProfileLearner } from "../../src/paios/profiles/learner.js";
import { handleProfile } from "../../src/paios/profiles/profile-requests.js";
import { isTrustedChat, readPreferences } from "../../src/paios/profiles/trust.js";
import type { Scheduler } from "../../src/paios/scheduler/scheduler.js";
import { ModelError, ModelOutputError } from "../../src/paios/synthesis/model-error.js";
import type { StructureRequest } from "../../src/paios/synthesis/provider.js";
import type { Workspace } from "../../src/paios/telegram/messaging.js";
import { FakeClock } from "./clock-contract.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const owner = "100";
const wife = "222";
const guest = "333";
const family: Workspace = { channel: "telegram", chatId: "-500" };
const trip: Workspace = { channel: "telegram", chatId: "-700" };
const wifesChat: Workspace = { channel: "telegram", chatId: wife };
const sentAt = "2026-12-01T10:00:00.000Z";
const later = new Date("2026-12-01T11:00:00.000Z");

type Fill = (request: StructureRequest) => Record<string, string>;

class Bench {
  readonly root = mkdtempSync(join(tmpdir(), "paios-profiles-"));
  readonly memory = createChatMemory(this.root);
  readonly profiles: ProfileStore = createProfileStore(this.root);
  readonly people = createPeople(this.root, {
    ownerId: owner,
    trustedPeople: new Map([
      ["wife", wife],
      ["darling", wife],
    ]),
  });
  readonly clock = new FakeClock(later.toISOString());
  readonly log: LogEvent[] = [];
  readonly asked: StructureRequest[] = [];
  /** Who is in each group, without the bot; every lookup of others fails. */
  members: string[] = [owner, wife];
  countFails = false;
  #messages = 0;

  constructor() {
    roots.push(this.root);
  }

  readonly provider = {
    memberCount: (): Promise<number> =>
      this.countFails
        ? Promise.reject(new Error("network down"))
        : Promise.resolve(this.members.length + 1),
    isMember: (_: Workspace, userId: string): Promise<boolean> =>
      Promise.resolve(this.members.includes(userId)),
  };

  /** Stores a message as the assistant does, and returns its record id. */
  says(
    authorId: string,
    text: string,
    workspace: Workspace = family,
    details: { sentAt?: string; role?: "statement" | "request" } = {},
  ): string {
    this.#messages += 1;
    return this.memory.save(ChatScope.of(workspace), {
      messageId: String(this.#messages),
      text,
      sentAt: details.sentAt ?? sentAt,
      authorId,
      role: details.role ?? "statement",
    }).record.id;
  }

  unread(limit = 5): ProfileNote[] {
    return this.profiles.unread(
      this.people.trusted().map(({ id }) => id),
      later,
      limit,
    );
  }

  /** Has the person say it, and the profile gain the preference. */
  knows(personId: string, preference: string, workspace: Workspace = family): string {
    const recordId = this.says(personId, `note: ${preference}`, workspace);
    this.profiles.learn(
      this.unread().filter((note) => note.recordId === recordId),
      [{ recordId, text: preference }],
    );
    return recordId;
  }

  texts(personId: string, workspace: Workspace = family): string[] {
    return this.profiles.read(personId, workspace).map(({ text }) => text);
  }

  learner(fill: Fill, signal?: AbortSignal): Scheduler {
    return createProfileLearner({
      profiles: this.profiles,
      people: this.people,
      synthesis: {
        structure: (request) => {
          this.asked.push(request);
          return new Promise((resolve) => {
            resolve(fill(request));
          });
        },
      },
      clock: this.clock,
      log: (event) => this.log.push(event),
      ...(signal === undefined ? {} : { signal }),
    });
  }

  asks(
    person: Person,
    words: string,
    form: Record<string, string>,
    workspace: Workspace = family,
  ): Promise<string> {
    const grant = this.people.authorize(person, "ask");
    Grant.require(grant, "ask");
    return handleProfile(
      grant,
      { words, workspace },
      {
        profiles: this.profiles,
        people: this.people,
        provider: this.provider,
        synthesis: { structure: () => Promise.resolve(form) },
        timeZone: "Europe/Kyiv",
      },
    );
  }
}

const windowSeat: Fill = () => ({
  source1: "1",
  preference1: "avoids window seats",
  words1: "never want a window seat",
});

// ---- Entries ----

test("only statements of trusted people are there to be read, each once", () => {
  const bench = new Bench();
  const first = bench.says(wife, "I never want a window seat again");
  bench.says(guest, "I love window seats");
  bench.memory.importMessages(ChatScope.of(family), [
    {
      messageId: "900",
      text: "imported, by a name alone",
      sentAt,
      authorName: "Wife",
    },
  ]);
  bench.says(wife, "forget my seats", family, { role: "request" });
  const [note, ...others] = bench.unread();
  assert.equal(others.length, 0);
  assert.equal(note?.recordId, first);
  bench.profiles.learn([note], []);
  assert.deepEqual(bench.unread(), []);
});

test("a document that a trusted person sends teaches nothing, a note does", () => {
  const bench = new Bench();
  const provenance = {
    adapter: "telegram-document",
    externalReference: { ...family, messageId: "1" },
    author: { id: owner },
    sentAt,
  };
  const path = join(bench.root, "article.txt");
  writeFileSync(path, "I never want a window seat");
  addFile(bench.root, path, provenance);
  const note = addNote(
    bench.root,
    { content: "I never want an aisle seat" },
    { ...provenance, adapter: "telegram-note", externalReference: { ...family, messageId: "2" } },
  );
  assert.deepEqual(bench.unread().map(({ recordId }) => recordId), [note.id]);
});

test("a message is left alone until it is old enough", () => {
  const bench = new Bench();
  bench.says(wife, "too fresh", family, { sentAt: "2026-12-01T11:00:01.000Z" });
  assert.deepEqual(bench.unread(), []);
});

test("notes read together are of one person in one chat", () => {
  const bench = new Bench();
  bench.says(wife, "one");
  bench.says(owner, "two");
  bench.says(wife, "three", wifesChat);
  bench.says(wife, "four");
  assert.deepEqual(bench.unread().map(({ text }) => text), ["one", "four"]);
  assert.deepEqual(bench.unread(1).map(({ text }) => text), ["one"]);
});

test("an entry learned in a private chat is read in that chat only", () => {
  const bench = new Bench();
  bench.knows(wife, "wants to give the owner a watch", wifesChat);
  bench.knows(wife, "avoids window seats", trip);
  assert.deepEqual(bench.texts(wife, family), ["avoids window seats"]);
  assert.deepEqual(bench.texts(wife, { channel: "telegram", chatId: owner }), [
    "avoids window seats",
  ]);
  assert.deepEqual(bench.texts(wife, wifesChat), [
    "wants to give the owner a watch",
    "avoids window seats",
  ]);
});

test("a private entry does not hide the same preference said to all", () => {
  const bench = new Bench();
  bench.knows(wife, "avoids window seats", wifesChat);
  bench.knows(wife, "Avoids window seats");
  bench.knows(wife, "avoids  window seats");
  assert.deepEqual(bench.texts(wife), ["Avoids window seats"]);
});

test("a forgotten entry is not learned again from its message, even an edited one", () => {
  const bench = new Bench();
  const recordId = bench.knows(wife, "avoids window seats");
  const [entry] = bench.profiles.read(wife, family);
  assert.ok(entry);
  bench.profiles.forget(owner, [entry.id]);
  assert.deepEqual(bench.texts(wife), ["avoids window seats"]);
  bench.profiles.forget(wife, [entry.id]);
  assert.deepEqual(bench.texts(wife), []);
  bench.memory.edit(ChatScope.of(family), { messageId: "1", text: "No window seat!" });
  assert.equal(
    bench.memory.get(ChatScope.of(family), recordId)?.normalizedText,
    "No window seat!",
  );
  assert.deepEqual(bench.unread(), []);
});

test("an edited message loses what it taught and is read again", () => {
  const bench = new Bench();
  bench.knows(wife, "avoids window seats");
  bench.memory.edit(ChatScope.of(family), { messageId: "1", text: "Aisle seats, please" });
  assert.deepEqual(bench.texts(wife), []);
  assert.deepEqual(bench.unread().map(({ text }) => text), ["Aisle seats, please"]);
});

test("what a message said before an edit is not learned after it", () => {
  const bench = new Bench();
  const recordId = bench.says(wife, "I never want a window seat");
  const notes = bench.unread();
  bench.memory.edit(ChatScope.of(family), { messageId: "1", text: "Never mind" });
  bench.profiles.learn(notes, [{ recordId, text: "avoids window seats" }]);
  assert.deepEqual(bench.texts(wife), []);
  assert.equal(bench.unread().length, 1);
});

test("an excluded message is never read", () => {
  const bench = new Bench();
  bench.profiles.exclude(bench.says(wife, "forwarded words of a stranger"));
  assert.deepEqual(bench.unread(), []);
});

test("the size limit holds whatever the model does, and the new entry stays", () => {
  const bench = new Bench();
  const long = (index: number): string =>
    `${String(index)} `.padEnd(maxEntryCharacters, "x");
  const count = Math.floor(maxProfileCharacters / maxEntryCharacters);
  for (let index = 0; index < count + 3; index += 1) {
    bench.knows(wife, long(index));
    assert.ok(bench.profiles.sizeOf(wife) <= maxProfileCharacters);
    assert.equal(bench.texts(wife).at(-1), long(index));
  }
  assert.equal(bench.texts(wife).length, count);
  assert.equal(bench.texts(wife)[0], long(3));
});

test("a chat that gets a new id keeps the entries learned in it", () => {
  const bench = new Bench();
  bench.knows(wife, "avoids window seats");
  const { database, close } = openKnowledgeDatabase(bench.root);
  database.exec("UPDATE message_sources SET chat_id = '-100500'");
  close();
  assert.equal(bench.profiles.read(wife, family)[0]?.chatId, "-100500");
});

// ---- Trust ----

test("a private chat of a trusted person is trusted, and one of a guest is not", async () => {
  const bench = new Bench();
  bench.members = [guest];
  assert.equal(await isTrustedChat(wifesChat, bench), true);
  assert.equal(await isTrustedChat({ channel: "telegram", chatId: guest }, bench), false);
});

test("a group is trusted only while its count holds nobody else", async () => {
  const bench = new Bench();
  assert.equal(await isTrustedChat(family, bench), true);
  bench.members = [owner, wife, guest];
  assert.equal(await isTrustedChat(family, bench), false);
  bench.members = [owner, guest];
  assert.equal(await isTrustedChat(family, bench), false);
  bench.members = [owner];
  assert.equal(await isTrustedChat(family, bench), true);
});

test("a group is not trusted when Telegram does not tell who is there", async () => {
  const bench = new Bench();
  bench.countFails = true;
  assert.equal(await isTrustedChat(family, bench), false);
  bench.countFails = false;
  const silent = {
    people: bench.people,
    provider: {
      ...bench.provider,
      isMember: () => Promise.reject(new Error("network down")),
    },
  };
  assert.equal(await isTrustedChat(family, silent), false);
});

test("a chat on a cloud model is given only what was learned in it", async () => {
  const bench = new Bench();
  bench.knows(wife, "avoids window seats");
  bench.knows(owner, "likes trains", trip);
  const texts = async (isLocal: boolean): Promise<string[]> =>
    (await readPreferences({ workspace: family, isLocal }, bench)).map(
      ({ person, text }) => `${person}: ${text}`,
    );
  assert.deepEqual(await texts(true), [
    "owner: likes trains",
    "wife: avoids window seats",
  ]);
  assert.deepEqual(await texts(false), ["wife: avoids window seats"]);
  bench.members.push(guest);
  assert.deepEqual(await texts(true), []);
});

// ---- Learning ----

test("a preference is learned with its source, on the words of the message", async () => {
  const bench = new Bench();
  const recordId = bench.says(wife, "I never want a window seat again");
  bench.says(guest, "I collect stamps");
  await bench.learner(windowSeat).tick();
  const [entry] = bench.profiles.read(wife, family);
  assert.equal(entry?.text, "avoids window seats");
  assert.equal(entry?.recordId, recordId);
  assert.equal(bench.asked.length, 1);
  assert.doesNotMatch(bench.asked[0]?.text ?? "", /stamps/);
});

test("a preference whose words nobody said is dropped", async () => {
  const bench = new Bench();
  bench.says(wife, "See you at six");
  await bench.learner(windowSeat).tick();
  assert.deepEqual(bench.texts(wife), []);
  assert.deepEqual(bench.unread(), []);
});

test("a preference is one short line", async () => {
  const bench = new Bench();
  bench.says(wife, "I never want a window seat again");
  await bench
    .learner((request) => ({
      ...windowSeat(request),
      preference1: `avoids\nwindow seats ${"very ".repeat(60)}`,
    }))
    .tick();
  const [text = ""] = bench.texts(wife);
  assert.match(text, /^avoids window seats very/);
  assert.ok(text.length <= maxEntryCharacters);
});

test("an unavailable model delays learning and loses nothing", async () => {
  const bench = new Bench();
  bench.says(wife, "I never want a window seat again");
  let isDown = true;
  const learner = bench.learner((request) => {
    if (isDown) {
      throw new ModelError("the model runtime is unreachable.");
    }
    return windowSeat(request);
  });
  for (let tries = 0; tries < 6; tries += 1) {
    assert.equal(await learner.tick(), true);
    bench.clock.set(new Date(later.getTime() + (tries + 1) * 3_600_000).toISOString());
  }
  assert.equal(bench.asked.length, 6);
  assert.deepEqual(bench.log.map(({ outcome }) => outcome), ["waiting"]);
  assert.equal(bench.unread().length, 1);
  isDown = false;
  await learner.tick();
  assert.deepEqual(bench.texts(wife), ["avoids window seats"]);
});

test("a model that is down is not asked again at once", async () => {
  const bench = new Bench();
  bench.says(wife, "I never want a window seat again");
  const learner = bench.learner(() => {
    throw new ModelError("the model runtime is unreachable.");
  });
  await learner.tick();
  await learner.tick();
  assert.equal(bench.asked.length, 1);
});

test("a message the model cannot make sense of does not hold up the next", async () => {
  const bench = new Bench();
  bench.says(owner, "asdf");
  bench.says(wife, "I never want a window seat again");
  const learner = bench.learner((request) => {
    if (request.text.includes("asdf")) {
      throw new ModelOutputError("not valid JSON.");
    }
    return windowSeat(request);
  });
  for (let tries = 1; tries <= 4; tries += 1) {
    await learner.tick();
    bench.clock.set(new Date(later.getTime() + tries * 3_600_000).toISOString());
  }
  assert.deepEqual(bench.texts(wife), ["avoids window seats"]);
  assert.ok(bench.log.some(({ outcome }) => outcome === "skipped"));
  assert.doesNotMatch(JSON.stringify(bench.log), /asdf|window/);
});

test("the learner begins nothing once it is told to stop", async () => {
  const bench = new Bench();
  bench.says(wife, "I never want a window seat again");
  await bench.learner(windowSeat, AbortSignal.abort()).tick();
  assert.equal(bench.asked.length, 0);
});

test("a full profile is condensed by the model before the oldest entry goes", async () => {
  const bench = new Bench();
  const count = Math.floor(maxProfileCharacters / maxEntryCharacters);
  for (let index = 0; index < count; index += 1) {
    bench.knows(wife, `${String(index)} `.padEnd(maxEntryCharacters, "x"));
  }
  bench.knows(wife, "keeps a secret about a birthday present for the owner", wifesChat);
  bench.says(wife, "I never want a window seat again");
  await bench
    .learner((request) => {
      if ("covered1" in request.schema.properties) {
        assert.doesNotMatch(request.text, /secret/);
        return { covered1: "3" };
      }
      return windowSeat(request);
    })
    .tick();
  const texts = bench.texts(wife);
  assert.equal(texts.at(-1), "avoids window seats");
  assert.equal(texts.length, count);
  assert.ok(!texts.some((text) => text.startsWith("2 ")));
  assert.ok(texts.some((text) => text.startsWith("0 ")));
});

test("a message edited while the model reads costs the profile no entry", async () => {
  const bench = new Bench();
  const count = Math.floor(maxProfileCharacters / maxEntryCharacters);
  for (let index = 0; index < count; index += 1) {
    bench.knows(wife, `${String(index)} `.padEnd(maxEntryCharacters, "x"));
  }
  bench.knows(wife, "likes long walks by the sea in autumn, and no crowds");
  const before = bench.texts(wife);
  bench.says(wife, "I never want a window seat again");
  bench.says(wife, "We had soup");
  let isEdited = false;
  const learner = bench.learner((request) => {
    if (!("covered1" in request.schema.properties)) {
      return windowSeat(request);
    }
    if (!isEdited) {
      isEdited = true;
      bench.memory.edit(ChatScope.of(family), {
        messageId: String(count + 2),
        text: "Sorry, I never want a window seat, ever",
      });
    }
    return { covered1: "3" };
  });
  await learner.tick();
  assert.ok(isEdited);
  assert.deepEqual(bench.texts(wife), before);
  assert.equal(bench.unread().length, 2);

  await learner.tick();
  assert.deepEqual(bench.texts(wife), [
    ...before.filter((text) => !text.startsWith("2 ")),
    "avoids window seats",
  ]);
  assert.equal(bench.unread().length, 0);
});

test("a full profile still takes the new entry when condensing fails", async () => {
  const bench = new Bench();
  const count = Math.floor(maxProfileCharacters / maxEntryCharacters);
  for (let index = 0; index < count; index += 1) {
    bench.knows(wife, `${String(index)} `.padEnd(maxEntryCharacters, "x"));
  }
  bench.knows(wife, "likes long walks by the sea in autumn, and no crowds");
  bench.says(wife, "I never want a window seat again");
  await bench
    .learner((request) => {
      if ("covered1" in request.schema.properties) {
        throw new ModelError("the model runtime is unreachable.");
      }
      return windowSeat(request);
    })
    .tick();
  assert.equal(bench.asked.length, 2);
  assert.equal(bench.texts(wife).at(-1), "avoids window seats");
  assert.ok(bench.profiles.sizeOf(wife) <= maxProfileCharacters);
});

// ---- Showing and forgetting ----

test("a person sees their own entries only, without private ones in a group", async () => {
  const bench = new Bench();
  const shared = bench.knows(wife, "avoids window seats");
  const elsewhere = bench.knows(wife, "likes trains", trip);
  const secret = bench.knows(wife, "plans a surprise", wifesChat);
  bench.knows(owner, "likes tea");
  const person = bench.people.identify(wife);
  const reply = await bench.asks(person, "what do you know about me?", { action: "show" });
  assert.match(reply, /avoids window seats/);
  assert.match(reply, new RegExp(`/show ${shared}`));
  assert.match(reply, /likes trains\n.*another chat/);
  assert.doesNotMatch(reply, new RegExp(elsewhere));
  assert.doesNotMatch(reply, new RegExp(`tea|surprise|${secret}`));
  const inPrivate = await bench.asks(person, "and here?", { action: "show" }, wifesChat);
  assert.match(inPrivate, /plans a surprise/);
});

test("a profile is neither shown nor changed where a guest listens", async () => {
  const bench = new Bench();
  bench.knows(wife, "avoids window seats");
  bench.members.push(guest);
  const person = bench.people.identify(wife);
  for (const form of [
    { action: "show" },
    { action: "forget", what: "window seats" },
  ]) {
    const reply = await bench.asks(person, "forget my window seats", form);
    assert.match(reply, /private chat/);
    assert.doesNotMatch(reply, /avoids/);
  }
  assert.deepEqual(bench.texts(wife), ["avoids window seats"]);
});

test("a guest is told that there is no profile of them", async () => {
  const bench = new Bench();
  bench.knows(wife, "avoids window seats");
  const reply = await bench.asks(
    bench.people.identify(guest),
    "what do you know about me?",
    { action: "show" },
  );
  assert.match(reply, /none of you/);
});

test("forgetting takes the entry that fits the words, and asks when several do", async () => {
  const bench = new Bench();
  bench.knows(wife, "avoids window seats");
  bench.knows(wife, "likes aisle seats");
  const person = bench.people.identify(wife);
  const forget = (what: string): Promise<string> =>
    bench.asks(person, `please forget that I ${what}`, { action: "forget", what });
  assert.match(await forget("like some seats"), /[Ww]hich/);
  assert.match(await forget("collect stamps"), /fits/);
  assert.equal(bench.texts(wife).length, 2);
  assert.match(await forget("avoid window seats"), /^Forgotten: avoids window seats/);
  assert.deepEqual(bench.texts(wife), ["likes aisle seats"]);
});

test("words the person did not say forget nothing", async () => {
  const bench = new Bench();
  bench.knows(wife, "avoids window seats");
  const person = bench.people.identify(wife);
  const reply = await bench.asks(person, "forget something", {
    action: "forget",
    what: "window seats",
  });
  assert.match(reply, /[Ww]hich/);
  assert.deepEqual(bench.texts(wife), ["avoids window seats"]);
});
