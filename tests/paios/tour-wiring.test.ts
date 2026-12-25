import * as assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { claimInstance } from "../../src/paios/assistant-process/instance.js";
import { runCli } from "../../src/paios/cli.js";
import type { CliIo } from "../../src/paios/cli-context.js";
import {
  ChatScope,
  createChatMemory,
} from "../../src/paios/knowledge/chat-memory.js";
import { createPeople } from "../../src/paios/people/people.js";
import type { Environment } from "../../src/paios/settings.js";
import {
  processMessage,
  runAssistantOnce,
  type AssistantDeps,
} from "../../src/paios/telegram/assistant.js";
import { createChatRegistry } from "../../src/paios/telegram/chat-registry.js";
import {
  isFreeText,
  parseIntent,
} from "../../src/paios/telegram/intent.js";
import {
  DeliveryError,
  type InboundMessage,
  type MessagingProvider,
  type OutboundReply,
  type Workspace,
} from "../../src/paios/telegram/messaging.js";
import {
  lastTourStep,
  tourStep,
  tourStepNamed,
  type TourStepName,
} from "../../src/paios/tour/steps.js";
import { createTourStore, type Tour } from "../../src/paios/tour/tours.js";
import { onlyLocal } from "./model-fakes.js";
import {
  FakeAssistantProvider,
  fakeSynthesis,
  inboundFor,
} from "./telegram-fakes.js";

const roots: string[] = [];
after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "paios-tour-wiring-"));
  roots.push(root);
  return root;
}

const owner = "100";
const wife = "222";
const family: Workspace = { channel: "telegram", chatId: "-500" };
const friends: Workspace = { channel: "telegram", chatId: "-600" };
const privateChat: Workspace = { channel: "telegram", chatId: owner };

/** A provider that knows its own name, and counts how often it is asked for. */
class NamedProvider extends FakeAssistantProvider {
  nameAsked = 0;

  botName(): Promise<string> {
    this.nameAsked += 1;
    return Promise.resolve("family_bot");
  }
}

/** The same provider, taking only texts up to this length. */
function narrowed(
  provider: NamedProvider,
  maxReplyLength: number,
): MessagingProvider {
  return {
    maxReplyLength,
    poll: () => provider.poll(),
    sendReply: (reply) => provider.sendReply(reply),
    sendFile: (file) => provider.sendFile(file),
    downloadAttachment: () => provider.downloadAttachment(),
    acknowledge: (cursor) => provider.acknowledge(cursor),
    leaveChat: (workspace) => provider.leaveChat(workspace),
    memberCount: (workspace) => provider.memberCount(workspace),
    isMember: (workspace, userId) => provider.isMember(workspace, userId),
    botName: () => provider.botName(),
  };
}

interface Bench {
  root: string;
  provider: NamedProvider;
  deps: AssistantDeps;
  /** How many texts a model was given, to read or to write. */
  modelCalls: () => number;
  /** The tour as the store has it. */
  tour: () => Tour | undefined;
  /** The step the tour is at, by name; undefined when no tour runs. */
  at: () => TourStepName | undefined;
  /** Puts the tour at this step in the family chat, with its text shown. */
  showing: (name: TourStepName) => void;
  texts: () => string[];
  /** Delivers the messages and does all that follows from them. */
  receive: (...messages: InboundMessage[]) => Promise<void>;
}

function bench(
  provider = new NamedProvider([]),
  /** What the model makes of free text; it fails when this throws. */
  reads?: Parameters<typeof fakeSynthesis>[1],
  /** The longest text the provider takes, when it is to be a short one. */
  maxReplyLength?: number,
  /** What the model answers a question with. */
  answer = "an answer",
  /** What the assistant is given besides, or instead. */
  extra: Partial<AssistantDeps> = {},
): Bench {
  const root = temporaryRoot();
  const synthesis = fakeSynthesis(answer, reads);
  const chats = createChatRegistry(root);
  chats.activate(family);
  const deps: AssistantDeps = {
    dataRoot: root,
    tempRoot: join(root, "tmp"),
    provider:
      maxReplyLength === undefined
        ? provider
        : narrowed(provider, maxReplyLength),
    models: onlyLocal(synthesis.provider),
    memory: createChatMemory(root),
    people: createPeople(root, {
      ownerId: owner,
      trustedPeople: new Map([["wife", wife]]),
    }),
    chats,
    sleep: () => Promise.resolve(),
    ...extra,
  };
  const tours = createTourStore(root);
  const tour = (): Tour | undefined => tours.active();
  return {
    root,
    provider,
    deps,
    modelCalls: () =>
      synthesis.requests.length +
      synthesis.converseCalls.length +
      synthesis.structureCalls.length,
    tour,
    at: () => {
      const current = tour();
      return current === undefined ? undefined : tourStep(current.step).name;
    },
    showing(name) {
      const { number } = tourStepNamed(name);
      tours.start(family);
      for (let passed = 1; passed < number; passed += 1) {
        assert.ok(tours.skip(family) !== undefined);
      }
      assert.equal(tours.markPosted({ workspace: family, step: number }), true);
    },
    texts: () => provider.sent.map(({ text }) => text),
    async receive(...messages) {
      for (const message of messages) {
        provider.receive(message);
      }
      await runAssistantOnce(deps);
    },
  };
}

let messageCount = 0;

/** What a person writes to the bot in the family chat, with its name in front. */
function said(text: string, extra: Partial<InboundMessage> = {}): InboundMessage {
  messageCount += 1;
  return inboundFor("text", {
    messageId: String(messageCount),
    cursor: String(messageCount),
    workspace: family,
    chatType: "shared",
    senderId: owner,
    addressed: true,
    text: `@family_bot ${text}`,
    prompt: text,
    ...extra,
  });
}

/** What the owner writes in the private chat with the bot. */
function saidInPrivate(text: string): InboundMessage {
  return said(text, { workspace: privateChat, chatType: "private", text });
}

/** What the owner writes in the family chat to nobody. */
function plain(text: string): InboundMessage {
  return said(text, { addressed: false, text });
}

const budget = "We agreed to keep the food budget at 600 a month";
const question = "what is our food budget?";

function locked(): Error {
  return Object.assign(new Error("database is locked"), {
    code: "ERR_SQLITE_ERROR",
    errcode: 5,
    errstr: "database is locked",
  });
}

function stepText(name: TourStepName): string {
  return tourStepNamed(name).text("family_bot");
}

function captureOutput(): { io: CliIo; out: () => string; err: () => string } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
    },
    out: () => out.join(""),
    err: () => err.join(""),
  };
}

/** Runs `./paios assistant ...` in a checkout whose data folder is `dataRoot`. */
async function assistantCommand(
  dataRoot: string,
  args: string[],
  settings: Environment = { TELEGRAM_OWNER_ID: owner },
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const { io, out, err } = captureOutput();
  const exitCode = await runCli(["assistant", ...args], temporaryRoot(), io, {
    environment: { PAIOS_DATA_ROOT: dataRoot, ...settings },
    stdin: () => "",
  });
  return { exitCode, stdout: out(), stderr: err() };
}

/** A data folder that an assistant serves, until the test is over. */
function servedDataRoot(t: { after: (release: () => void) => void }): string {
  const dataRoot = temporaryRoot();
  const instance = claimInstance(dataRoot);
  assert.ok(instance !== undefined);
  t.after(() => {
    instance.release();
  });
  return dataRoot;
}

// ---- Row 20: the commands as `parseIntent` reads them ----

test("parseIntent recognises the three commands of the tour and nothing near them", () => {
  const read = (text: string, prompt?: string): ReturnType<typeof parseIntent> =>
    parseIntent(
      inboundFor("text", { text, ...(prompt === undefined ? {} : { prompt }) }),
    );
  assert.deepEqual(read("/demo"), { kind: "demo", action: "start" });
  assert.deepEqual(read("/demo next"), { kind: "demo", action: "next" });
  assert.deepEqual(read("/demo stop"), { kind: "demo", action: "stop" });
  // As a group sends it: the provider takes the bot's name out.
  assert.deepEqual(read("/demo@family_bot next", "/demo next"), {
    kind: "demo",
    action: "next",
  });

  for (const text of [
    "/demonstrate",
    "demo",
    "/demo please",
    "/demo nextstop",
    "/demos",
    "please /demo",
  ]) {
    const message = inboundFor("text", { text });
    const intent = parseIntent(message);
    assert.deepEqual(intent, { kind: "capture" }, text);
    assert.equal(isFreeText(message, intent), true, text);
  }
});

test("a forwarded /demo is only stored", async () => {
  const { receive, texts, tour, deps, modelCalls } = bench();
  await receive(said("/demo", { forwarded: true }));

  assert.equal(tour(), undefined);
  assert.equal(texts().length, 1);
  assert.match(texts()[0] ?? "", /forwarded, so I only stored it/);
  assert.equal(modelCalls(), 0);
  const stored = createChatMemory(deps.dataRoot).search(
    ChatScope.of(family),
    '"demo"',
  );
  assert.equal(stored.length, 1);
});

// ---- Row 19: commands that cannot be done say why ----

test("a command of the tour that cannot be done gives a short reason and starts no tour", async () => {
  const { deps, tour } = bench();
  const reply = async (message: InboundMessage): Promise<string> =>
    (await processMessage(message, deps)).text;

  assert.match(await reply(said("/demo next")), /^No tour is running\./);
  assert.match(await reply(said("/demo stop")), /^No tour is running\./);
  assert.match(await reply(saidInPrivate("/demo")), /belongs in a group/);
  assert.match(
    await reply(said("/demo", { workspace: friends })),
    /do not listen to this chat/,
  );
  assert.equal(tour(), undefined);
});

test("only the owner starts, skips, or ends a tour", async () => {
  const { deps, tour, at, showing } = bench();
  const refused = /^Only the owner can/;
  const fromWife = (text: string): Promise<{ text: string }> =>
    processMessage(said(text, { senderId: wife }), deps);

  assert.match((await fromWife("/demo")).text, refused);
  assert.equal(tour(), undefined);

  showing("answers-with-sources");
  for (const command of ["/demo", "/demo next", "/demo stop"]) {
    assert.match((await fromWife(command)).text, refused, command);
    assert.equal(at(), "answers-with-sources", command);
    assert.equal(tour()?.posted, true, command);
  }
});

test("a step is skipped only in the chat of the tour, and the tour is ended from any chat", async () => {
  const { deps, at, showing } = bench();
  deps.chats.activate(friends);
  showing("answers-with-sources");

  const elsewhere = await processMessage(
    said("/demo next", { workspace: friends }),
    deps,
  );
  assert.match(elsewhere.text, /held in another chat/);
  assert.equal(at(), "answers-with-sources");

  const ended = await processMessage(saidInPrivate("/demo stop"), deps);
  assert.match(ended.text, /^The tour is over\./);
  assert.equal(at(), undefined);
});

// ---- Row 12: a command of the tour never does a step ----

test("a /demo command that is handled does not count as doing the step", async () => {
  const { receive, at, tour, texts, showing, modelCalls } = bench();
  showing("answers-with-sources");

  // Any request of the owner does this step; the tour's own commands do not.
  await receive(said("/demo"));
  assert.equal(at(), "answers-with-sources");
  assert.equal(tour()?.posted, true);
  assert.deepEqual(texts(), [stepText("answers-with-sources")]);

  await receive(said("/demo next"));
  assert.equal(at(), "sealed-memory");
  assert.deepEqual(texts().slice(1), [stepText("sealed-memory")]);

  // The step on sealed memory is done by a request in the private chat.
  await receive(saidInPrivate("/demo"));
  assert.equal(at(), "sealed-memory");
  assert.match(texts().at(-1) ?? "", /belongs in a group/);

  await receive(saidInPrivate("/demo stop"));
  assert.equal(at(), undefined);
  assert.ok(texts().every((text) => text.trim().length > 0));
  assert.equal(modelCalls(), 0);
});

test("a /demo written to nobody is stored and moves nothing", async () => {
  const { receive, at, texts, showing } = bench();
  showing("silent-remembering");
  await receive(said("/demo next", { addressed: false, text: "/demo next" }));
  assert.equal(at(), "silent-remembering");
  assert.deepEqual(texts(), []);
});

// ---- Row 15: the answer first, then the step ----

test("the whole answer goes out before the next step", async () => {
  // Only short texts are taken, so the answer and the step come in parts.
  const { receive, at, tour, texts, showing } = bench(
    new NamedProvider([]),
    undefined,
    300,
    "a line of the answer\n".repeat(30),
  );
  await receive(plain(budget));
  showing("answers-with-sources");
  await receive(said(question));

  const step = stepText("sealed-memory");
  const firstOfStep = texts().findIndex((text) => text.startsWith("Tour, step 3"));
  assert.ok(firstOfStep > 1, "the answer came in parts");
  const answer = texts().slice(0, firstOfStep).join("\n");
  assert.match(answer, /^a line of the answer/);
  assert.match(answer, /Sources:/);
  assert.doesNotMatch(answer, /Tour, step/);
  // Parts are cut at line ends, so the lines of the step are all there, in order.
  const lines = (text: string): string[] =>
    text.split("\n").filter((line) => line.trim() !== "");
  assert.deepEqual(lines(texts().slice(firstOfStep).join("\n")), lines(step));
  assert.ok(texts().every((text) => text.length <= 300));
  assert.equal(at(), "sealed-memory");
  assert.equal(tour()?.posted, true);
});

test("an answer that was not delivered or not given leaves the step open", async () => {
  class Refusing extends NamedProvider {
    override sendReply(reply: OutboundReply): Promise<void> {
      return reply.text.startsWith("Tour, step")
        ? super.sendReply(reply)
        : Promise.reject(new DeliveryError("refused", { retryable: false }));
    }
  }
  const refused = bench(new Refusing([]));
  refused.showing("answers-with-sources");
  await refused.receive(said(question));
  assert.equal(refused.at(), "answers-with-sources");
  assert.deepEqual(refused.texts(), []);

  const failing = bench(new NamedProvider([]), () => {
    throw new Error("the model is away");
  });
  failing.showing("answers-with-sources");
  await failing.receive(said("tell us about the budget"));
  assert.equal(failing.at(), "answers-with-sources");
  assert.equal(failing.texts().length, 1);
  assert.match(failing.texts()[0] ?? "", /could not read that as a request/);

  // The owner then moves on by hand.
  await failing.receive(said("/demo next"));
  assert.equal(failing.at(), "sealed-memory");
});

test("a request of the owner is told to the tour when it arrives and when it is answered", async () => {
  const { receive, at, texts, showing, tour, provider } = bench();
  const sent = (): OutboundReply[] => provider.sent;
  showing("answers-with-sources");

  // Another person's request, and the owner's plain words, do not do the step.
  await receive(said(question, { senderId: wife }));
  await receive(plain("Dinner is at seven"));
  assert.equal(at(), "answers-with-sources");
  assert.equal(tour()?.awaited.length, 0);

  await receive(said(question));
  assert.equal(at(), "sealed-memory");
  assert.equal(texts().at(-1), stepText("sealed-memory"));

  await receive(saidInPrivate(question));
  assert.equal(at(), "summary-of-the-day");
  assert.deepEqual(texts().at(-1), stepText("summary-of-the-day"));
  // Posted once, and in the group, though the request came in the private chat.
  assert.deepEqual(
    sent()
      .filter(({ text }) => text.startsWith("Tour, step 4"))
      .map(({ workspace }) => workspace.chatId),
    [family.chatId],
  );
});

test("the steps show the bot's own name, which is asked for only when a step is written", async () => {
  const { receive, texts, provider: named, showing } = bench();
  await receive(said("/help"));
  await receive(said("Dinner is at seven", { addressed: false, text: "Dinner is at seven" }));
  assert.equal(named.nameAsked, 0);

  showing("silent-remembering");
  await receive(said("/demo next"));
  assert.match(texts().at(-1) ?? "", /"@family_bot what is our food budget\?"/);
  assert.equal(named.nameAsked, 1);
});

// ---- Row 8: the terminal command refuses with a reason ----

test("the terminal start refuses while the assistant is not running or no owner is set", async (t) => {
  const stopped = temporaryRoot();
  createChatRegistry(stopped).activate(family);
  const notRunning = await assistantCommand(stopped, ["demo"]);
  assert.notEqual(notRunning.exitCode, 0);
  assert.match(notRunning.stderr, /The assistant is not running/);
  assert.equal(notRunning.stdout, "");
  assert.equal(createTourStore(stopped).active(), undefined);

  const served = servedDataRoot(t);
  createChatRegistry(served).activate(family);
  for (const settings of [{}, { TELEGRAM_OWNER_ID: "  " }]) {
    const ownerless = await assistantCommand(served, ["demo"], settings);
    assert.notEqual(ownerless.exitCode, 0);
    assert.match(ownerless.stderr, /TELEGRAM_OWNER_ID is not set/);
    assert.equal(ownerless.stdout, "");
    assert.equal(createTourStore(served).active(), undefined);
  }
});

test("the terminal start refuses when the owner put the bot in no group", async (t) => {
  const served = servedDataRoot(t);
  // The private chat is no group, and a listed group was not chosen by the owner.
  createChatRegistry(served).activate(privateChat);
  const { exitCode, stderr } = await assistantCommand(served, ["demo"], {
    TELEGRAM_OWNER_ID: owner,
    TELEGRAM_ALLOWED_CHAT_IDS: family.chatId,
  });
  assert.notEqual(exitCode, 0);
  assert.match(stderr, /no group to hold the tour in/);
  assert.match(stderr, /only listed in TELEGRAM_ALLOWED_CHAT_IDS does not count/);
  assert.equal(createTourStore(served).active(), undefined);
});

// ---- Row 9: the entries of the command line ----

test("assistant demo starts the tour in the last group, and demo stop ends it", async (t) => {
  const served = servedDataRoot(t);
  const chats = createChatRegistry(served);
  chats.activate(family);
  await new Promise((resolve) => setTimeout(resolve, 5));
  chats.activate(friends);
  const tours = createTourStore(served);

  const started = await assistantCommand(served, ["demo"]);
  assert.equal(started.exitCode, 0, started.stderr);
  assert.match(started.stdout, /started in the chat -600\b/);
  assert.match(started.stdout, /first step arrives there within about 10 seconds/);
  assert.deepEqual(
    [tours.active()?.workspace.chatId, tours.active()?.step, tours.active()?.posted],
    [friends.chatId, 1, false],
  );

  // Once more: the step that is current is due again, and nothing else moves.
  assert.equal(tours.markPosted({ workspace: friends, step: 1 }), true);
  const again = await assistantCommand(served, ["demo"]);
  assert.equal(again.exitCode, 0);
  assert.match(again.stdout, /already running in the chat -600, at step 1 of 8/);
  assert.deepEqual([tours.active()?.step, tours.active()?.posted], [1, false]);

  // All steps done, the closing message still on its way: no "step 9 of 8".
  for (let step = 1; step < lastTourStep; step += 1) {
    assert.ok(tours.skip(friends) !== undefined);
  }
  assert.deepEqual([tours.active()?.step, tours.active()?.posted], [lastTourStep, false]);
  const closing = await assistantCommand(served, ["demo"]);
  assert.equal(closing.exitCode, 0);
  assert.doesNotMatch(closing.stdout, /step \d+ of \d+/);
  assert.match(
    closing.stdout,
    /already running in the chat -600, and all its steps are done\. Its closing message arrives there within about 10 seconds/,
  );
  assert.equal(tours.active()?.step, lastTourStep);

  const stopped = await assistantCommand(served, ["demo", "stop"]);
  assert.equal(stopped.exitCode, 0);
  assert.match(stopped.stdout, /The tour is ended/);
  assert.equal(tours.active(), undefined);

  const none = await assistantCommand(served, ["demo", "stop"]);
  assert.equal(none.exitCode, 0);
  assert.match(none.stdout, /No tour is running/);
});

test("an unknown demo command shows the usage, which names the tour", async (t) => {
  const served = servedDataRoot(t);
  createChatRegistry(served).activate(family);
  for (const args of [["demo", "x"], ["demo", "stop", "now"], ["demo", "next"]]) {
    const { exitCode, stderr, stdout } = await assistantCommand(served, args);
    assert.equal(exitCode, 2, args.join(" "));
    assert.equal(stdout, "");
    assert.match(stderr, /^ {2}\.\/paios assistant demo\b/m);
    assert.match(stderr, /^ {2}\.\/paios assistant demo stop\b/m);
  }
  assert.equal(createTourStore(served).active(), undefined);
});

// ---- Row 22: /help ----

test("/help names the tour and still fits one message", async () => {
  const { deps } = bench();
  const { maxReplyLength } = deps.provider;
  const { text } = await processMessage(saidInPrivate("/help"), deps);
  for (const command of ["/demo", "/demo next", "/demo stop"]) {
    assert.ok(text.includes(command), command);
  }
  assert.match(text, /^Tour:$/m);
  assert.ok(text.length <= maxReplyLength, `${String(text.length)} characters`);
});

// ---- Findings of the review ----

test("a failed answer that is sent late does not do the step", async () => {
  class Unreachable extends NamedProvider {
    isAway = true;

    override sendReply(reply: OutboundReply): Promise<void> {
      return this.isAway
        ? Promise.reject(new Error("connection lost"))
        : super.sendReply(reply);
    }
  }
  const provider = new Unreachable([]);
  const { receive, at, tour, texts, showing } = bench(provider, () => {
    throw new Error("the model is away");
  });
  showing("answers-with-sources");

  // The reply says what failed; it is saved, and cannot be sent yet.
  await receive(said("tell us about the budget"));
  assert.deepEqual(texts(), []);
  assert.equal(at(), "answers-with-sources");
  assert.equal(tour()?.awaited.length, 1);

  // Sent at a later try, as after a restart: still a failure, and no step done.
  provider.isAway = false;
  await receive();
  assert.equal(texts().length, 1);
  assert.match(texts()[0] ?? "", /could not read that as a request/);
  assert.equal(at(), "answers-with-sources");
  assert.equal(tour()?.posted, true);

  // A good answer that is sent late does the step.
  provider.isAway = true;
  const good = bench(provider);
  good.showing("answers-with-sources");
  await good.receive(said(question));
  assert.equal(good.at(), "answers-with-sources");
  provider.isAway = false;
  await good.receive();
  assert.equal(good.at(), "sealed-memory");
});

test("a fixed command or a tapped button does not do a step; a request does", async () => {
  const { receive, at, tour, showing, modelCalls } = bench();
  const tapped = (extra: Partial<InboundMessage> = {}): InboundMessage => {
    const { text, prompt, ...rest } = said("", extra);
    void text;
    void prompt;
    return {
      ...rest,
      kind: "callback",
      callback: { payload: "view:none", callbackId: "1" },
    };
  };
  const inPrivate = { workspace: privateChat, chatType: "private" } as const;

  // Sealed memory: pressing Start in the private chat sends /start.
  showing("sealed-memory");
  for (const command of [
    "/start",
    "/help",
    "/grounded",
    "/model",
    "/permissions",
    "/recent",
    "/show none",
  ]) {
    await receive(saidInPrivate(command));
    assert.equal(at(), "sealed-memory", command);
    assert.equal(tour()?.awaited.length, 0, command);
  }
  await receive(tapped(inPrivate));
  assert.equal(at(), "sealed-memory");
  assert.equal(modelCalls(), 0);
  await receive(saidInPrivate(question));
  assert.equal(at(), "summary-of-the-day");

  // A step answered in the group: the same commands there do not do it.
  for (const command of ["/start", "/help", "/model", "/recent"]) {
    await receive(said(command));
    assert.equal(at(), "summary-of-the-day", command);
  }
  await receive(tapped());
  assert.equal(at(), "summary-of-the-day");
  assert.equal(tour()?.awaited.length, 0);
  // The kinds a step can mean: a summary, a question, words of one's own.
  await receive(said("summarize today"));
  assert.equal(at(), "reminders");
  await receive(said("/ask what is our food budget"));
  assert.equal(at(), "voice-messages");
});

test("a /demo next that waited behind an answer does not skip the step that followed", async () => {
  const { receive, at, tour, texts, showing, deps } = bench();
  showing("answers-with-sources");

  // Both arrive before either is worked on: the answer moves the tour on by
  // itself, and the command meant the step that was shown when it was sent.
  await receive(said(question), said("/demo next"));
  assert.equal(at(), "sealed-memory");
  assert.equal(tour()?.posted, true);
  assert.deepEqual(
    texts().filter((text) => text.startsWith("Tour, step")),
    [stepText("sealed-memory")],
  );
  assert.ok(texts().every((text) => text.trim().length > 0));

  // Worked on twice, as after a crash before its request was finished: one skip.
  const next = said("/demo next");
  await receive(next);
  assert.equal(at(), "summary-of-the-day");
  assert.equal(tour()?.posted, true);
  assert.deepEqual(await processMessage(next, deps), { text: "" });
  assert.equal(at(), "summary-of-the-day");

  // One that arrives at the step it means skips it, as before.
  await receive(said("/demo next"));
  assert.equal(at(), "reminders");
});

test("the note of a handled request is tried again when the store is locked for a moment", async () => {
  // The store is locked exactly when the tour is told that the request was
  // handled: the clock is read inside that change of the store.
  let isArmed = false;
  let lockedTimes = 0;
  let sleeps = 0;
  const events: string[] = [];
  const { receive, at, tour, texts, showing } = bench(
    new NamedProvider([]),
    undefined,
    undefined,
    undefined,
    {
      clock: {
        now() {
          if (isArmed) {
            isArmed = false;
            lockedTimes += 1;
            throw locked();
          }
          return new Date();
        },
      },
      log(event) {
        events.push(`${event.event}:${event.outcome}`);
        // The request is finished and reported; the tour is told next.
        isArmed = event.event === "message" && event.outcome === "handled";
      },
      sleep() {
        sleeps += 1;
        return Promise.resolve();
      },
    },
  );
  showing("answers-with-sources");
  await receive(said(question));

  assert.equal(lockedTimes, 1);
  assert.equal(sleeps, 1);
  assert.equal(at(), "sealed-memory");
  assert.equal(tour()?.posted, true);
  assert.equal(texts().at(-1), stepText("sealed-memory"));
  assert.ok(!events.includes("requests:error"), events.join(" "));
});
