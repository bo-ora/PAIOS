import * as assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";

import {
  inspectKnowledgeDatabase,
  openKnowledgeDatabase,
} from "../../src/paios/knowledge/database.js";
import type { LogEvent } from "../../src/paios/logging.js";
import { createReminderStore } from "../../src/paios/scheduler/reminders.js";
import type { Scheduler } from "../../src/paios/scheduler/scheduler.js";
import { createChatRegistry } from "../../src/paios/telegram/chat-registry.js";
import {
  isFreeText,
  parseIntent,
  type Intent,
} from "../../src/paios/telegram/intent.js";
import {
  DeliveryError,
  type InboundMessage,
  type OutboundReply,
  type Workspace,
} from "../../src/paios/telegram/messaging.js";
import { isTelegramGroup } from "../../src/paios/telegram/telegram-provider.js";
import {
  findTourStep,
  lastTourStep,
  shownTourSteps,
  tourSkipCommand,
  tourStep,
  tourStepNamed,
  tourSteps,
  tourStopCommand,
  type TourStepName,
} from "../../src/paios/tour/steps.js";
import {
  createTourScheduler,
  type TourSchedulerDeps,
} from "../../src/paios/tour/tour-scheduler.js";
import {
  chooseTourChat,
  createTourStore,
  judgeTourEvent,
  tourEventOf,
  tourMessageKey,
  type Tour,
  type TourChatCandidate,
  type TourEvent,
  type TourStore,
} from "../../src/paios/tour/tours.js";
import { FakeClock } from "./clock-contract.js";
import { inboundFor } from "./telegram-fakes.js";

const roots: string[] = [];
after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

const tourSources = join(process.cwd(), "src", "paios", "tour");

const owner = "100";
const wife = "200";
const family: Workspace = { channel: "telegram", chatId: "-500" };
const friends: Workspace = { channel: "telegram", chatId: "-600" };
const privateChat: Workspace = { channel: "telegram", chatId: owner };
const start = "2026-12-25T10:00:00.000Z";
/** The longest message Telegram takes. */
const telegramLimit = 4_096;

interface Bench {
  root: string;
  clock: FakeClock;
  tours: TourStore;
  sent: OutboundReply[];
  texts: () => string[];
  log: LogEvent[];
  /** What sending to a chat fails with. */
  failing: Map<string, Error>;
  provider: TourSchedulerDeps["provider"];
  scheduler: (extra?: Partial<TourSchedulerDeps>) => Scheduler;
  /** The step the tour is at, by name; undefined when no tour runs. */
  at: () => TourStepName | undefined;
}

function bench(): Bench {
  const root = mkdtempSync(join(tmpdir(), "paios-tour-"));
  roots.push(root);
  const clock = new FakeClock(start);
  const tours = createTourStore(root, clock);
  const sent: OutboundReply[] = [];
  const log: LogEvent[] = [];
  const failing = new Map<string, Error>();
  const provider = {
    maxReplyLength: telegramLimit,
    sendReply: async (reply: OutboundReply) => {
      await Promise.resolve();
      const failure = failing.get(reply.workspace.chatId);
      if (failure !== undefined) {
        throw failure;
      }
      sent.push(reply);
    },
  };
  const scheduler = (extra: Partial<TourSchedulerDeps> = {}): Scheduler =>
    createTourScheduler({
      tours,
      clock,
      provider,
      botName: "@family_bot",
      log: (event) => log.push(event),
      ...extra,
    });
  const at = (): TourStepName | undefined => {
    const tour = tours.active();
    return tour === undefined ? undefined : tourStep(tour.step).name;
  };
  const texts = (): string[] => sent.map(({ text }) => text);
  return { root, clock, tours, sent, texts, log, failing, provider, scheduler, at };
}

let messageCount = 0;

/** A message of the owner in the family chat, as the provider delivers it. */
function message(extra: Partial<InboundMessage> = {}): InboundMessage {
  messageCount += 1;
  return inboundFor("text", {
    messageId: String(messageCount),
    cursor: String(messageCount),
    workspace: family,
    chatType: "shared",
    senderId: owner,
    addressed: false,
    text: "Dinner is at seven",
    ...extra,
  });
}

const request = (extra: Partial<InboundMessage> = {}): InboundMessage =>
  message({ addressed: true, text: "@family_bot what is our food budget?", ...extra });

const privateRequest = (): InboundMessage =>
  request({ workspace: privateChat, chatType: "private" });

const voice = (extra: Partial<InboundMessage> = {}): InboundMessage => {
  const { text, ...rest } = message(extra);
  void text;
  return { ...rest, kind: "voice" };
};

function event(of: InboundMessage, phase: "received" | "handled"): TourEvent {
  const made = tourEventOf(of, owner, phase);
  assert.ok(made !== undefined, "the message makes no event");
  return made;
}

/** The owner asks, and the request is handled with its reply sent. */
function ask(tours: TourStore, of: InboundMessage): Tour | undefined {
  tours.observe(event(of, "received"));
  return tours.observe(event(of, "handled"));
}

/** Puts a tour in the family chat at a step, with the text of that step sent. */
function tourAt(tours: TourStore, name: TourStepName): void {
  tours.end();
  tours.start(family);
  for (let step = 1; step < tourStepNamed(name).number; step += 1) {
    assert.ok(tours.skip(family) !== undefined);
  }
  assert.equal(tours.markPosted({ workspace: family, step: tourStepNamed(name).number }), true);
}

function locked(): Error {
  return Object.assign(new Error("database is locked"), {
    code: "ERR_SQLITE_ERROR",
    errcode: 5,
    errstr: "database is locked",
  });
}

// ---- The steps (row 11) ----

test("the tour shows eight abilities and then closes", () => {
  assert.deepEqual(
    tourSteps.map(({ number, name, kind }) => [number, name, kind]),
    [
      [1, "silent-remembering", "silent"],
      [2, "answers-with-sources", "answered"],
      [3, "sealed-memory", "private"],
      [4, "summary-of-the-day", "answered"],
      [5, "reminders", "answered"],
      [6, "voice-messages", "voice"],
      [7, "charts", "answered"],
      [8, "reports", "answered"],
      [9, "closing", "closing"],
    ],
  );
  assert.equal(lastTourStep, 9);
});

test("every step says the ability, what to do, what to expect, and how to leave", () => {
  for (const step of tourSteps.slice(0, 8)) {
    const text = step.text("@family_bot");
    const [heading, ability] = text.split("\n\n");
    assert.equal(heading, `Tour, step ${String(step.number)} of 8: ${step.title}.`);
    assert.match(ability ?? "", /^I /, `${step.name} names the ability in the first person`);
    assert.match(text, /\nTry it: .*"[^"]+"/, `${step.name} says what to do`);
    assert.match(text, /\nExpect: \S/, `${step.name} says what to expect`);
    assert.ok(text.includes(tourSkipCommand), `${step.name} says how to skip`);
    assert.ok(text.includes(tourStopCommand), `${step.name} says how to end`);
    assert.match(text, /reply to me (here )?with \/demo next/);
  }
});

test("every text fits one message, with a long name of the bot too", () => {
  for (const step of tourSteps) {
    for (const name of [undefined, "family_bot", `@${"b".repeat(32)}`]) {
      const text = step.text(name);
      assert.ok(text.length <= telegramLimit, step.name);
      assert.ok(text.trim().length > 0);
    }
  }
});

test("the examples show the exact mention, however the name is given", () => {
  const answers = tourStepNamed("answers-with-sources");
  for (const name of ["family_bot", "@family_bot", " @family_bot "]) {
    assert.ok(answers.text(name).includes('"@family_bot what is our food budget?"'));
  }
  assert.ok(answers.text().includes('ask: "what is our food budget?"'));
  assert.ok(!answers.text().includes("@"));
  for (const step of tourSteps.filter(({ kind }) => kind === "answered")) {
    assert.ok(step.text("family_bot").includes(`"@family_bot ${step.example ?? "?"}"`));
  }
  // Written without a mention: to stay silent, or in the private chat.
  for (const name of ["silent-remembering", "sealed-memory"] as const) {
    const step = tourStepNamed(name);
    assert.ok(step.text("family_bot").includes(`"${step.example ?? "?"}"`));
    assert.ok(!step.text("family_bot").includes('"@family_bot'));
  }
  assert.ok(!tourStepNamed("sealed-memory").text("family_bot").includes("@family_bot"));
});

test("every quoted example reads as what its step means", () => {
  const read = (text: string): { kind: string; intent: Intent; free: boolean } => {
    const written = inboundFor("text", { text });
    const intent = parseIntent(written);
    return { kind: intent.kind, intent, free: isFreeText(written, intent) };
  };
  const example = (name: TourStepName): string => {
    const { example: words } = tourStepNamed(name);
    assert.ok(words !== undefined);
    return words;
  };
  // Stored in silence: not addressed, and no question by its form.
  const statement = message({ text: example("silent-remembering") });
  assert.equal(parseIntent(statement).kind, "capture");
  assert.equal(tourEventOf(statement, owner, "received")?.kind, "statement");
  for (const amount of tourStepNamed("charts").extras) {
    assert.equal(parseIntent(message({ text: amount })).kind, "capture");
  }
  assert.equal(read(example("answers-with-sources")).kind, "ask");
  assert.equal(read(example("sealed-memory")).kind, "ask");
  const summary = read(example("summary-of-the-day")).intent;
  assert.ok(summary.kind === "summarize" && summary.recent?.period !== undefined);
  assert.equal(summary.recordId, undefined);
  // Free text, which the request interpreter reads; no command takes it away.
  for (const name of ["reminders", "charts", "reports"] as const) {
    assert.equal(read(example(name)).free, true, name);
  }
  assert.equal(read(tourStepNamed("reminders").extras[0] ?? "").kind, "ask");
  // Far enough ahead that a slow local model has read it before it is due.
  assert.match(example("reminders"), /in 10 minutes/);
  assert.doesNotMatch(example("reminders"), /\b[1-9] minutes?\b/);
});

test("each step says what is special about it", () => {
  const text = (name: TourStepName): string => tourStepNamed(name).text("family_bot");
  const first = text("silent-remembering");
  assert.match(first, /a new message here, not a reply to me/);
  assert.match(first, /If nothing happens: group privacy must be off for me in @BotFather/);
  assert.match(first, /remove me from this group and add me again/);
  // Removing the bot ends the tour: the text says how to get it back.
  assert.match(
    first,
    /Removing me ends the tour, so start it again afterwards: write \/demo@family_bot in this group\./,
  );
  assert.match(tourStepNamed("silent-remembering").text(), /start it again afterwards: write \/demo with my name/);

  assert.match(text("sealed-memory"), /private chat/);
  assert.match(text("sealed-memory"), /reply to me here with \/demo next/);

  const reminders = text("reminders");
  assert.match(reminders, /"@family_bot remind us in 10 minutes to stretch"/);
  assert.match(reminders, /Expect: I confirm it now, and the reminder comes here ten minutes later\./);
  assert.match(reminders, /The tour goes on meanwhile/);
  assert.doesNotMatch(reminders, /two minutes|2 minutes/);
  assert.match(reminders, /"@family_bot what reminders do we have\?".*extra and not needed/);

  const voiceText = text("voice-messages");
  assert.doesNotMatch(voiceText, /transcri|text of it|what you said/i);

  const charts = text("charts");
  assert.ok(charts.indexOf('"July food 12 300"') < charts.indexOf("Try it:"));
  assert.match(charts, /"August food 13 850"/);
  assert.match(charts, /Only the request for the chart moves the tour on/);
});

test("the closing text says the tour is over and what needs setup", () => {
  const closing = tourStepNamed("closing").text("family_bot");
  assert.match(closing, /^The tour is over\./);
  for (const ability of [
    "calendar",
    "email",
    "morning brief",
    "web search",
    "history import",
    "profiles",
    "choice of model (/model)",
  ]) {
    assert.ok(closing.includes(ability), ability);
  }
  assert.match(closing, /need setup/);
  assert.match(closing, /HOW_TO_USE\.md/);
  assert.ok(!closing.includes(tourSkipCommand));
});

// ---- Which group (row 10) ----

test("the group activated last holds the tour", () => {
  const chat = (
    chatId: string,
    activatedAt: string,
    channel = "telegram",
  ): TourChatCandidate => ({
    channel,
    chatId,
    activatedAt,
  });
  assert.equal(chooseTourChat([], isTelegramGroup), undefined);
  assert.deepEqual(
    chooseTourChat(
      [
        chat("-500", "2026-12-01T10:00:00.000Z"),
        chat("-600", "2026-12-20T10:00:00.000Z"),
        chat("-700", "2026-12-10T10:00:00.000Z"),
      ],
      isTelegramGroup,
    ),
    friends,
  );
  // Never the private chat, and never a chat of another channel.
  assert.equal(
    chooseTourChat([chat(owner, "2026-12-24T10:00:00.000Z")], isTelegramGroup),
    undefined,
  );
  assert.deepEqual(
    chooseTourChat(
      [
        chat(owner, "2026-12-24T10:00:00.000Z"),
        chat("-900", "2026-12-23T10:00:00.000Z", "matrix"),
        chat("-500", "2026-12-01T10:00:00.000Z"),
      ],
      isTelegramGroup,
    ),
    family,
  );
  // The same instant: the same choice, in whatever order they are given.
  const tied = [chat("-500", start), chat("-600", start), chat("-550", start)];
  assert.deepEqual(chooseTourChat(tied, isTelegramGroup), friends);
  assert.deepEqual(chooseTourChat([...tied].reverse(), isTelegramGroup), friends);
});

test("what a group is, is the adapter's word and not the tour's", () => {
  const chats: TourChatCandidate[] = [
    { channel: "telegram", chatId: "-500", activatedAt: "2026-12-20T10:00:00.000Z" },
    { channel: "telegram", chatId: owner, activatedAt: "2026-12-24T10:00:00.000Z" },
  ];
  // An adapter whose groups have no negative id: the tour follows it blindly.
  const seen: string[] = [];
  const onlyThePositive = (
    chat: TourChatCandidate,
  ): chat is TourChatCandidate & { channel: "telegram" } => {
    seen.push(chat.chatId);
    return !chat.chatId.startsWith("-");
  };
  assert.deepEqual(chooseTourChat(chats, onlyThePositive), privateChat);
  assert.deepEqual(seen.sort(), ["-500", owner]);
  assert.equal(
    chooseTourChat(chats, (chat): chat is TourChatCandidate & { channel: "telegram" } => {
      void chat;
      return false;
    }),
    undefined,
  );

  // The Telegram adapter's own rule.
  const telegram = (chatId: string, channel = "telegram"): boolean =>
    isTelegramGroup({ channel, chatId });
  assert.equal(telegram("-500"), true);
  assert.equal(telegram("-1001234567890"), true);
  assert.equal(telegram(owner), false);
  assert.equal(telegram("-500", "matrix"), false);
  assert.equal(telegram("-"), false);

  // No convention of a provider is written into the tour module.
  for (const file of readdirSync(tourSources)) {
    const source = readFileSync(join(tourSources, file), "utf8");
    assert.doesNotMatch(source, /startsWith\("-"\)|channel === "telegram"|channel: "telegram"/, file);
  }
});

test("the registry lists what the owner activated, and nothing else", () => {
  const { root } = bench();
  // Listed in the settings only: active, yet never written down.
  const chats = createChatRegistry(root, new Set(["-800"]));
  assert.deepEqual(chats.list(), []);
  assert.equal(chooseTourChat(chats.list(), isTelegramGroup), undefined);
  chats.activate(family);
  chats.activate(friends);
  chats.activate({ ...friends, threadId: "7" });
  const database = new DatabaseSync(join(root, "knowledge.sqlite"));
  try {
    const set = database.prepare("UPDATE chats SET activated_at = ? WHERE chat_id = ?");
    set.run("2026-12-20T10:00:00.000Z", family.chatId);
    set.run("2026-12-10T10:00:00.000Z", friends.chatId);
  } finally {
    database.close();
  }
  assert.deepEqual(
    chats.list().map(({ chatId }) => chatId),
    ["-500", "-600"],
  );
  assert.deepEqual(chooseTourChat(chats.list(), isTelegramGroup), family);
  // Removed from: no longer a place for a tour.
  chats.deactivate(family);
  assert.deepEqual(chooseTourChat(chats.list(), isTelegramGroup), friends);
  chats.deactivate(friends);
  assert.equal(chooseTourChat(chats.list(), isTelegramGroup), undefined);
});

// ---- The store ----

test("a tour starts at the first step, still to be posted", () => {
  const { tours } = bench();
  assert.equal(tours.active(), undefined);
  const { outcome, tour } = tours.start({ ...family, threadId: "7" });
  assert.equal(outcome, "started");
  assert.deepEqual(tour, {
    workspace: family,
    step: 1,
    posted: false,
    changedAt: start,
    awaited: [],
    counted: [],
  });
  assert.deepEqual(tours.active(), tour);
});

test("starting again in the same chat posts the current step again", async () => {
  const { tours, scheduler, texts, at } = bench();
  tourAt(tours, "reminders");
  assert.equal(tours.start(family).outcome, "reposted");
  assert.equal(at(), "reminders");
  assert.equal(tours.active()?.posted, false);
  await scheduler().tick();
  assert.deepEqual(texts(), [tourStepNamed("reminders").text("family_bot")]);
});

test("starting in another chat moves the tour there, to its first step", async () => {
  const { tours, scheduler, sent, at } = bench();
  tourAt(tours, "reminders");
  const { outcome, tour } = tours.start(friends);
  assert.equal(outcome, "moved");
  assert.deepEqual([tour.workspace, tour.step, tour.posted], [friends, 1, false]);
  assert.equal(at(), "silent-remembering");
  await scheduler().tick();
  assert.deepEqual(sent.map(({ workspace }) => workspace), [friends]);
});

test("a step is skipped only in the tour's chat, and never past the end", () => {
  const { tours, at } = bench();
  assert.equal(tours.skip(family), undefined);
  tourAt(tours, "silent-remembering");
  assert.equal(tours.skip(friends), undefined);
  assert.equal(tours.skip(privateChat), undefined);
  assert.equal(at(), "silent-remembering");
  const skipped = tours.skip({ ...family, threadId: "7" });
  assert.deepEqual([skipped?.step, skipped?.posted], [2, false]);
  for (let step = 2; step < lastTourStep; step += 1) {
    tours.skip(family);
  }
  assert.equal(at(), "closing");
  assert.equal(tours.skip(family), undefined);
  assert.equal(at(), "closing");
});

test("the tour ends when told to, and says whether one ran", () => {
  const { tours } = bench();
  assert.equal(tours.end(), false);
  tourAt(tours, "charts");
  assert.equal(tours.end({ workspace: friends, step: 7 }), false);
  assert.equal(tours.end({ workspace: family, step: 6 }), false);
  assert.ok(tours.active() !== undefined);
  assert.equal(tours.end(), true);
  assert.equal(tours.active(), undefined);
  assert.equal(tours.observe(event(message(), "received")), undefined);
});

// ---- What finishes a step (rows 13 and 14) ----

test("the owner's doing each step in turn leads through the whole tour", async () => {
  const { tours, scheduler, texts, at } = bench();
  const ticking = scheduler();
  tours.start(family);
  await ticking.tick();
  const done: (() => Tour | undefined)[] = [
    () => tours.observe(event(message(), "received")),
    () => ask(tours, request()),
    () => ask(tours, privateRequest()),
    () => ask(tours, request()),
    () => ask(tours, request()),
    () => tours.observe(event(voice(), "received")),
    () => ask(tours, request()),
    () => ask(tours, request({ workspace: { ...family, threadId: "7" } })),
  ];
  for (const [index, act] of done.entries()) {
    assert.equal(at(), tourSteps[index]?.name);
    assert.equal(act()?.step, index + 2);
    await ticking.tick();
  }
  assert.deepEqual(
    texts(),
    tourSteps.map((step) => step.text("family_bot")),
  );
  assert.equal(tours.active(), undefined);
  await ticking.tick();
  assert.equal(texts().length, 9);
});

test("only what the step asks for finishes it", () => {
  const { tours, at } = bench();
  const stays = (name: TourStepName, events: TourEvent[]): void => {
    for (const one of events) {
      assert.equal(tours.observe(one), undefined, `${name}: ${one.kind}`);
    }
    assert.equal(at(), name);
  };
  const handled = (of: InboundMessage): TourEvent[] => [
    event(of, "received"),
    event(of, "handled"),
  ];
  tourAt(tours, "silent-remembering");
  stays("silent-remembering", [
    ...handled(request()),
    ...handled(privateRequest()),
    event(voice(), "received"),
    event(message({ workspace: friends }), "received"),
  ]);
  tours.skip(family);
  tours.markPosted({ workspace: family, step: 2 });
  stays("answers-with-sources", [
    event(message(), "received"),
    event(voice(), "received"),
    ...handled(privateRequest()),
    ...handled(request({ workspace: friends })),
  ]);
  tours.skip(family);
  tours.markPosted({ workspace: family, step: 3 });
  stays("sealed-memory", [
    event(message(), "received"),
    ...handled(request()),
    event(voice({ workspace: privateChat, chatType: "private", addressed: true }), "received"),
  ]);
  tourAt(tours, "voice-messages");
  stays("voice-messages", [event(message(), "received"), ...handled(request())]);
  // Spoken in a topic of the chat: the tour belongs to the chat.
  assert.equal(
    tours.observe(event(voice({ workspace: { ...family, threadId: "7" } }), "received"))?.step,
    7,
  );
});

test("another person, an edited message and a forwarded one make no event", () => {
  for (const phase of ["received", "handled"] as const) {
    assert.equal(tourEventOf(message({ senderId: wife }), owner, phase), undefined);
    assert.equal(tourEventOf(request({ senderId: wife }), owner, phase), undefined);
    assert.equal(tourEventOf(voice({ senderId: wife }), owner, phase), undefined);
    assert.equal(tourEventOf(message({ edited: true }), owner, phase), undefined);
    assert.equal(tourEventOf(request({ edited: true }), owner, phase), undefined);
    assert.equal(tourEventOf(message({ forwarded: true }), owner, phase), undefined);
    assert.equal(tourEventOf(request({ forwarded: true }), owner, phase), undefined);
    assert.equal(tourEventOf(voice({ forwarded: true }), owner, phase), undefined);
  }
  // Nothing that was only stored is reported as handled.
  assert.equal(tourEventOf(message(), owner, "handled"), undefined);
  assert.equal(tourEventOf(voice(), owner, "handled"), undefined);
  // A file that nobody addressed is no statement.
  assert.equal(
    tourEventOf(message({ kind: "document" }), owner, "received"),
    undefined,
  );
  const asked = request();
  assert.deepEqual(tourEventOf(asked, owner, "handled"), {
    kind: "request-handled",
    workspace: family,
    chatType: "shared",
    message: tourMessageKey(asked),
  });
});

test("the same message moves the tour on once, however often it is seen", () => {
  const { tours, at } = bench();
  tourAt(tours, "summary-of-the-day");
  const asked = request();
  assert.equal(ask(tours, asked)?.step, 5);
  tours.markPosted({ workspace: family, step: 5 });
  // Delivered again and answered again, now that the next step waits for a request.
  assert.equal(ask(tours, asked), undefined);
  assert.equal(tours.observe(event(asked, "handled")), undefined);
  assert.equal(at(), "reminders");
  assert.deepEqual(tours.active()?.awaited, []);

  tourAt(tours, "voice-messages");
  const spoken = voice();
  assert.equal(tours.observe(event(spoken, "received"))?.step, 7);
  assert.deepEqual(tours.active()?.counted, [tourMessageKey(spoken)]);
  // Its name is kept when the tour starts over in another chat.
  assert.deepEqual(tours.start(friends).tour.counted, [tourMessageKey(spoken)]);
});

test("a request moves nothing until it is handled", () => {
  const { tours, at } = bench();
  tourAt(tours, "answers-with-sources");
  const asked = request();
  // Stored twice, and its reply tried more than once, before it is finished.
  assert.equal(tours.observe(event(asked, "received")), undefined);
  assert.equal(tours.observe(event(asked, "received")), undefined);
  assert.deepEqual(tours.active()?.awaited, [tourMessageKey(asked)]);
  assert.equal(at(), "answers-with-sources");
  assert.equal(tours.observe(event(asked, "handled"))?.step, 3);
  assert.equal(tours.observe(event(asked, "handled")), undefined);
  assert.equal(at(), "sealed-memory");
});

test("a request sent before the step was posted does not finish it", async () => {
  const { tours, scheduler, at } = bench();
  tourAt(tours, "summary-of-the-day");
  const first = request();
  const early = request();
  tours.observe(event(first, "received"));
  tours.observe(event(early, "received"));
  assert.equal(tours.observe(event(first, "handled"))?.step, 5);
  // Asked at the step before, answered once the next step stands.
  assert.equal(tours.observe(event(early, "handled")), undefined);
  // Asked while the text of the next step is not out yet.
  const hasty = request();
  tours.observe(event(hasty, "received"));
  await scheduler().tick();
  assert.equal(tours.active()?.posted, true);
  assert.equal(tours.observe(event(early, "handled")), undefined);
  assert.equal(tours.observe(event(hasty, "handled")), undefined);
  assert.equal(at(), "reminders");
  // Asked after it: this one counts.
  assert.equal(ask(tours, request())?.step, 6);
});

test("nothing finishes a step whose text was not sent", () => {
  const { tours, at } = bench();
  tours.start(family);
  assert.equal(tours.observe(event(message(), "received")), undefined);
  assert.equal(at(), "silent-remembering");
  const tour = tours.active();
  assert.ok(tour !== undefined);
  assert.equal(judgeTourEvent(tour, event(message(), "received")), "ignore");
  assert.equal(
    judgeTourEvent({ ...tour, posted: true }, event(message(), "received")),
    "advance",
  );
  const asked = request();
  const second = { ...tour, step: 2 };
  assert.equal(judgeTourEvent(second, event(asked, "received")), "ignore");
  assert.equal(judgeTourEvent({ ...second, posted: true }, event(asked, "received")), "await");
  assert.equal(judgeTourEvent({ ...second, posted: true }, event(asked, "handled")), "ignore");
  assert.equal(
    judgeTourEvent({ ...second, awaited: [tourMessageKey(asked)] }, event(asked, "handled")),
    "advance",
  );
  assert.equal(
    judgeTourEvent(
      { ...second, awaited: [tourMessageKey(asked)], counted: [tourMessageKey(asked)] },
      event(asked, "handled"),
    ),
    "ignore",
  );
});

// ---- Posting (row 16) ----

test("a step that became current before a restart is posted once after it", async () => {
  const { root, clock, tours, provider, texts } = bench();
  tourAt(tours, "silent-remembering");
  assert.equal(tours.observe(event(message(), "received"))?.step, 2);
  // Another process, which knows only what is on the disk.
  const restarted = createTourScheduler({
    tours: createTourStore(root, clock),
    clock,
    provider,
    botName: "family_bot",
  });
  assert.equal(await restarted.tick(), true);
  assert.equal(await restarted.tick(), true);
  assert.deepEqual(texts(), [tourStepNamed("answers-with-sources").text("family_bot")]);
  assert.equal(createTourStore(root).active()?.posted, true);
});

test("a restart at a posted step sends nothing and waits at the same step", async () => {
  const { root, clock, tours, provider, texts } = bench();
  tourAt(tours, "answers-with-sources");
  const asked = request();
  tours.observe(event(asked, "received"));
  const again = createTourStore(root, clock);
  await createTourScheduler({ tours: again, clock, provider }).tick();
  assert.deepEqual(texts(), []);
  assert.equal(again.active()?.step, 2);
  assert.equal(again.observe(event(asked, "handled"))?.step, 3);
});

test("a step sent but not marked before a crash is repeated once", async () => {
  const { tours, scheduler, texts } = bench();
  tours.start(family);
  let isCrashing = true;
  const crashing = scheduler({
    tours: {
      ...tours,
      markPosted: (sent) => {
        if (isCrashing) {
          throw new Error("crashed");
        }
        return tours.markPosted(sent);
      },
    },
  });
  assert.equal(await crashing.tick(), false);
  assert.equal(texts().length, 1);
  assert.equal(tours.active()?.posted, false);
  // The same process goes on: it only marks.
  isCrashing = false;
  assert.equal(await crashing.tick(), true);
  assert.equal(texts().length, 1);
  assert.equal(tours.active()?.posted, true);

  // A new process knows nothing of what was sent: once more, and no more.
  const other = bench();
  other.tours.start(family);
  await other.scheduler({
    tours: { ...other.tours, markPosted: () => { throw new Error("crashed"); } },
  }).tick();
  const restarted = other.scheduler();
  await restarted.tick();
  await restarted.tick();
  assert.equal(other.texts().length, 2);
  assert.equal(new Set(other.texts()).size, 1);
});

test("a step that cannot be sent is tried again with growing pauses", async () => {
  const { tours, scheduler, clock, failing, texts, log } = bench();
  tours.start(family);
  failing.set(family.chatId, new Error("network down"));
  const ticking = scheduler();
  assert.equal(await ticking.tick(), true);
  assert.equal(await ticking.tick(), true);
  assert.deepEqual(log, [
    { event: "tour", outcome: "waiting", workspace: "telegram:-500", reason: "Error" },
  ]);
  failing.delete(family.chatId);
  // Not before the pause is over.
  clock.advance(500);
  await ticking.tick();
  assert.deepEqual(texts(), []);
  clock.advance(500);
  await ticking.tick();
  assert.equal(texts().length, 1);
  assert.equal(tours.active()?.posted, true);
  assert.equal(log.at(-1)?.outcome, "posted");
});

test("the pause is as long as the provider asks for", async () => {
  const { tours, scheduler, clock, failing, texts } = bench();
  tours.start(family);
  failing.set(
    family.chatId,
    new DeliveryError("Too Many Requests", { retryable: true, retryAfterSeconds: 30 }),
  );
  const ticking = scheduler();
  await ticking.tick();
  failing.delete(family.chatId);
  clock.advance(29_000);
  await ticking.tick();
  assert.deepEqual(texts(), []);
  clock.advance(1_000);
  await ticking.tick();
  assert.equal(texts().length, 1);
});

test("a chat that refuses for a day ends the tour; a lost connection never does", async () => {
  const day = 24 * 60 * 60 * 1_000;
  const refused = bench();
  refused.tours.start(family);
  refused.failing.set(family.chatId, new DeliveryError("Forbidden", { retryable: false }));
  const ticking = refused.scheduler();
  await ticking.tick();
  refused.clock.advance(day - 2_000);
  await ticking.tick();
  assert.ok(refused.tours.active() !== undefined);
  refused.clock.advance(2_000);
  await ticking.tick();
  assert.equal(refused.tours.active(), undefined);
  assert.equal(refused.log.at(-1)?.outcome, "undeliverable");
  assert.deepEqual(refused.texts(), []);

  const lost = bench();
  lost.tours.start(family);
  lost.failing.set(family.chatId, new Error("network down"));
  const waiting = lost.scheduler();
  await waiting.tick();
  lost.clock.advance(2 * day);
  await waiting.tick();
  assert.equal(lost.tours.active()?.step, 1);
});

test("a locked store is waited out and logged once; the tick never rejects", async () => {
  const { tours, scheduler, texts, log } = bench();
  tours.start(family);
  let isLocked = true;
  const ticking = scheduler({
    tours: {
      ...tours,
      active: () => {
        if (isLocked) {
          throw locked();
        }
        return tours.active();
      },
    },
  });
  assert.equal(await ticking.tick(), false);
  assert.equal(await ticking.tick(), false);
  assert.deepEqual(log, [
    { event: "tours", outcome: "waiting", reason: "database is locked" },
  ]);
  isLocked = false;
  assert.equal(await ticking.tick(), true);
  assert.equal(texts().length, 1);
});

test("a store that is really locked is told as away, and nothing is sent", async () => {
  const { root, tours, scheduler, texts } = bench();
  tours.start(family);
  const holder = new DatabaseSync(join(root, "knowledge.sqlite"));
  const ticking = scheduler();
  try {
    holder.exec("BEGIN EXCLUSIVE");
    assert.equal(await ticking.tick(), false);
    assert.deepEqual(texts(), []);
    holder.exec("ROLLBACK");
  } finally {
    holder.close();
  }
  assert.equal(await ticking.tick(), true);
  assert.equal(texts().length, 1);
});

test("a step left while its text is on the way is not marked, and none is skipped", async () => {
  const { tours, clock, texts, sent } = bench();
  tours.start(family);
  let isFirst = true;
  const ticking = createTourScheduler({
    tours,
    clock,
    botName: "family_bot",
    provider: {
      maxReplyLength: telegramLimit,
      sendReply: (reply) => {
        sent.push(reply);
        if (isFirst) {
          isFirst = false;
          // The owner skips the step at this very moment.
          assert.equal(tours.skip(family)?.step, 2);
        }
        return Promise.resolve();
      },
    },
  });
  await ticking.tick();
  assert.deepEqual([tours.active()?.step, tours.active()?.posted], [2, false]);
  await ticking.tick();
  await ticking.tick();
  assert.deepEqual(texts(), [
    tourStepNamed("silent-remembering").text("family_bot"),
    tourStepNamed("answers-with-sources").text("family_bot"),
  ]);
  assert.equal(tours.active()?.posted, true);
});

test("a tour that moved while a step was on the way starts over in the new chat", async () => {
  const { tours, clock, sent } = bench();
  tours.start(family);
  const ticking = createTourScheduler({
    tours,
    clock,
    provider: {
      maxReplyLength: telegramLimit,
      sendReply: (reply) => {
        sent.push(reply);
        if (sent.length === 1) {
          tours.start(friends);
        }
        return Promise.resolve();
      },
    },
  });
  await ticking.tick();
  await ticking.tick();
  assert.deepEqual(sent.map(({ workspace }) => workspace), [family, friends]);
  assert.deepEqual(tours.active()?.workspace, friends);
  assert.equal(tours.active()?.posted, true);
});

test("ticks do not overlap, and a long text goes out in parts, each once", async () => {
  const { tours, scheduler, texts, sent, clock } = bench();
  tours.start(family);
  const ticking = scheduler();
  await Promise.all([ticking.tick(), ticking.tick()]);
  assert.equal(texts().length, 1);

  tours.start(family);
  const parts: string[] = [];
  let failures = 1;
  const narrow = createTourScheduler({
    tours,
    clock,
    provider: {
      maxReplyLength: 200,
      sendReply: ({ text }) => {
        if (parts.length === 1 && failures > 0) {
          failures -= 1;
          return Promise.reject(new Error("network down"));
        }
        parts.push(text);
        return Promise.resolve();
      },
    },
  });
  await narrow.tick();
  assert.equal(parts.length, 1);
  clock.advance(1_000);
  await narrow.tick();
  assert.ok(parts.length > 1);
  assert.ok(parts.every((part) => part.length <= 200));
  assert.equal(new Set(parts).size, parts.length);
  assert.equal(parts.join(" ").replace(/\s+/g, " "), tourStep(1).text().replace(/\s+/g, " "));
  assert.equal(sent.length, 1);
});

test("the closing message ends the tour when it was sent, not before", async () => {
  const { tours, scheduler, failing, clock, texts, at } = bench();
  tourAt(tours, "reports");
  assert.equal(ask(tours, request())?.step, 9);
  failing.set(family.chatId, new Error("network down"));
  const ticking = scheduler();
  await ticking.tick();
  assert.equal(at(), "closing");
  failing.delete(family.chatId);
  clock.advance(1_000);
  await ticking.tick();
  assert.deepEqual(texts(), [tourStepNamed("closing").text("family_bot")]);
  assert.equal(tours.active(), undefined);
  // A silent observer again: nothing the owner writes brings a step.
  assert.equal(tours.observe(event(message(), "received")), undefined);
  await ticking.tick();
  assert.equal(texts().length, 1);
});

// ---- The table (row 17) ----

test("a store of the current version gets the table of tours when it is opened", () => {
  const { root, tours } = bench();
  const chats = createChatRegistry(root);
  chats.activate(family);
  createReminderStore(root).add({
    source: "42",
    workspace: family,
    authorId: owner,
    text: "book the hotel",
    dueAt: "2027-01-01T00:00:00.000Z",
    timeZone: "Europe/Kyiv",
  });
  const tables = (database: DatabaseSync): string[] =>
    database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'demo_tours'")
      .all()
      .map((row) => String(row.name));
  const snapshot = (database: DatabaseSync): string =>
    JSON.stringify([
      database.prepare("SELECT * FROM chats").all(),
      database.prepare("SELECT * FROM reminders").all(),
      database.prepare("SELECT * FROM schema_metadata").all(),
    ]);
  // As the version before the tour left it.
  const old = new DatabaseSync(join(root, "knowledge.sqlite"));
  let before: string;
  try {
    old.exec("DROP TABLE demo_tours");
    assert.deepEqual(tables(old), []);
    assert.equal(old.prepare("SELECT version FROM schema_metadata").get()?.version, 5);
    before = snapshot(old);
  } finally {
    old.close();
  }
  assert.equal(inspectKnowledgeDatabase(root), "current");

  assert.equal(tours.active(), undefined);
  const { database, close } = openKnowledgeDatabase(root);
  try {
    assert.deepEqual(tables(database), ["demo_tours"]);
    assert.equal(snapshot(database), before);
  } finally {
    close();
  }
  assert.equal(inspectKnowledgeDatabase(root), "current");
  assert.equal(tours.start(family).outcome, "started");
  assert.equal(inspectKnowledgeDatabase(root), "current");
});

// ---- The chat goes or moves (row 18) ----

test("the tour ends when the bot is removed from its chat", async () => {
  const { root, tours, scheduler, texts } = bench();
  const chats = createChatRegistry(root);
  chats.activate(family);
  chats.activate(friends);
  tours.start(family);
  chats.deactivate(friends);
  assert.equal(tours.active()?.step, 1);
  chats.deactivate(family);
  assert.equal(tours.active(), undefined);
  await scheduler().tick();
  assert.deepEqual(texts(), []);
});

test("the tour moves with its chat, and nothing goes to the old id", async () => {
  const { root, tours, scheduler, sent, at } = bench();
  const chats = createChatRegistry(root);
  chats.activate(family);
  tourAt(tours, "answers-with-sources");
  tours.skip(family);
  const moved: Workspace = { channel: "telegram", chatId: "-100500" };
  chats.migrate(family, moved.chatId);
  assert.deepEqual(tours.active()?.workspace, moved);
  assert.equal(at(), "sealed-memory");
  await scheduler().tick();
  assert.deepEqual(sent.map(({ workspace }) => workspace), [moved]);
  // The owner's messages under the new id count; under the old one they do not.
  tours.skip(moved);
  tours.markPosted({ workspace: moved, step: 4 });
  assert.equal(ask(tours, request()), undefined);
  assert.equal(ask(tours, request({ workspace: moved }))?.step, 5);
  // A chat that holds no tour moves without touching it.
  chats.activate(friends);
  chats.migrate(friends, "-100600");
  assert.deepEqual(tours.active()?.workspace, moved);
});

// ---- Apart from models and memory (row 21) ----

test("the tour module asks no model and reads no memory", () => {
  const folder = join(process.cwd(), "src", "paios", "tour");
  const files = readdirSync(folder).filter((name) => name.endsWith(".ts"));
  assert.deepEqual(files.sort(), ["steps.ts", "tour-scheduler.ts", "tours.ts"]);
  const imports = files.flatMap((name) =>
    [...readFileSync(join(folder, name), "utf8").matchAll(/from "([^"]+)"/g)].map(
      (match) => match[1] ?? "",
    ),
  );
  assert.ok(imports.length > 0);
  for (const path of imports) {
    assert.doesNotMatch(
      path,
      /synthesis|model|provider|records|chat-memory|profiles|transcription|tools/,
      path,
    );
  }
  assert.deepEqual(
    imports.filter((path) => !path.startsWith(".") && !path.startsWith("node:")),
    [],
  );
});

test("a whole tour leaves no memory record and keeps no text of its own", async () => {
  const { root, tours, scheduler, texts } = bench();
  const ticking = scheduler();
  tours.start(family);
  await ticking.tick();
  tours.observe(event(message({ text: "We agreed to keep the food budget at 600 a month" }), "received"));
  await ticking.tick();
  ask(tours, request());
  await ticking.tick();
  assert.equal(texts().length, 3);
  const database = new DatabaseSync(join(root, "knowledge.sqlite"));
  try {
    const count = (table: string): unknown =>
      database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count;
    assert.equal(count("records"), 0);
    assert.equal(count("message_sources"), 0);
    assert.equal(count("assistant_requests"), 0);
    assert.equal(count("reminders"), 0);
    const row = JSON.stringify(database.prepare("SELECT * FROM demo_tours").all());
    assert.doesNotMatch(row, /food budget|Tour, step|Try it/);
  } finally {
    database.close();
  }
});

// ---- Findings of the review ----

test("the numbers, the total and the headings come from the list of steps", () => {
  assert.deepEqual(
    tourSteps.map(({ number }) => number),
    tourSteps.map((_, index) => index + 1),
  );
  assert.equal(shownTourSteps, tourSteps.filter(({ kind }) => kind !== "closing").length);
  assert.equal(lastTourStep, tourSteps.length);
  for (const step of tourSteps) {
    const [first] = step.text("family_bot").split("\n\n");
    if (step.kind === "closing") {
      assert.doesNotMatch(first ?? "", /^Tour, step/);
    } else {
      assert.equal(
        first,
        `Tour, step ${String(step.number)} of ${String(shownTourSteps)}: ${step.title}.`,
      );
    }
    assert.equal(findTourStep(step.number), step);
    assert.equal(tourStepNamed(step.name), step);
  }
  assert.equal(findTourStep(0), undefined);
  assert.equal(findTourStep(lastTourStep + 1), undefined);
  // Nothing in the source repeats a number or the total by hand.
  const source = readFileSync(join(tourSources, "steps.ts"), "utf8");
  assert.doesNotMatch(source, /number: \d|heading\(\d|= 8;/);
});

test("a stored step that the tour does not have ends the tour instead of failing", async () => {
  const { root, tours, scheduler, texts, log } = bench();
  const write = (step: number): void => {
    tours.end();
    tours.start(family);
    const database = new DatabaseSync(join(root, "knowledge.sqlite"));
    try {
      database.prepare("UPDATE demo_tours SET step = ?, posted = 1").run(step);
    } finally {
      database.close();
    }
  };
  const rows = (): number => {
    const database = new DatabaseSync(join(root, "knowledge.sqlite"));
    try {
      return database.prepare("SELECT * FROM demo_tours").all().length;
    } finally {
      database.close();
    }
  };

  write(lastTourStep + 33);
  assert.equal(rows(), 1);
  const ticking = scheduler();
  assert.equal(await ticking.tick(), true);
  assert.equal(await ticking.tick(), true);
  assert.deepEqual(texts(), []);
  assert.equal(tours.active(), undefined);
  assert.equal(rows(), 0);
  assert.deepEqual(log, []);

  // Whatever looks at it first ends it: an event, a skip, a start.
  write(lastTourStep + 1);
  assert.equal(tours.observe(event(message(), "received")), undefined);
  assert.equal(rows(), 0);
  write(lastTourStep + 1);
  assert.equal(tours.skip(family), undefined);
  assert.equal(rows(), 0);
  write(lastTourStep + 1);
  const { outcome, tour } = tours.start(family);
  assert.deepEqual([outcome, tour.step, tour.posted], ["started", 1, false]);
});

test("a request to skip means the step that was shown when it arrived, and skips once", () => {
  const { tours, at } = bench();
  const key = (of: InboundMessage): string => tourMessageKey(of);

  // Noted at a shown step, then worked on twice: one skip.
  tourAt(tours, "answers-with-sources");
  const next = request({ text: "/demo next" });
  tours.requestSkip(family, key(next));
  tours.requestSkip(family, key(next));
  assert.deepEqual(tours.active()?.awaited, [key(next)]);
  assert.equal(tours.skip(family, key(next))?.step, 3);
  assert.deepEqual(tours.active()?.counted, [key(next)]);
  assert.equal(tours.skip(family, key(next)), undefined);
  tours.markPosted({ workspace: family, step: 3 });
  assert.equal(tours.skip(family, key(next)), undefined);
  // Delivered again after it did its work: not noted anew.
  tours.requestSkip(family, key(next));
  assert.deepEqual(tours.active()?.awaited, []);
  assert.equal(tours.skip(family, key(next)), undefined);
  assert.equal(at(), "sealed-memory");

  // It waited behind an answer that moved the tour on: the new step stays.
  tourAt(tours, "answers-with-sources");
  const asked = request();
  const queued = request({ text: "/demo next" });
  tours.observe(event(asked, "received"));
  tours.requestSkip(family, key(queued));
  assert.equal(tours.observe(event(asked, "handled"))?.step, 3);
  assert.equal(tours.skip(family, key(queued)), undefined);
  tours.markPosted({ workspace: family, step: 3 });
  assert.equal(tours.skip(family, key(queued)), undefined);
  assert.equal(at(), "sealed-memory");

  // Sent before the text of the step was out, or in another chat: not noted.
  tours.end();
  tours.start(family);
  const early = request({ text: "/demo next" });
  tours.requestSkip(family, key(early));
  tours.markPosted({ workspace: family, step: 1 });
  tours.requestSkip(friends, key(early));
  assert.deepEqual(tours.active()?.awaited, []);
  assert.equal(tours.skip(family, key(early)), undefined);
  assert.equal(at(), "silent-remembering");
  // In a topic of the chat it counts: the tour belongs to the chat.
  tours.requestSkip({ ...family, threadId: "7" }, key(early));
  assert.equal(tours.skip(family, key(early))?.step, 2);
});

test("a chat that gets a new id keeps the time it was activated, and a listed one stays heard", () => {
  const { root } = bench();
  const chats = createChatRegistry(root, new Set(["-800"]));
  chats.activate(family);
  chats.activate(friends);
  const database = new DatabaseSync(join(root, "knowledge.sqlite"));
  try {
    const at = database.prepare("UPDATE chats SET activated_at = ? WHERE chat_id = ?");
    at.run("2026-01-01T10:00:00.000Z", family.chatId);
    at.run("2026-12-20T10:00:00.000Z", friends.chatId);
  } finally {
    database.close();
  }
  assert.deepEqual(chooseTourChat(chats.list(), isTelegramGroup), friends);

  // The old group is upgraded by Telegram today: it is not the newest for that.
  chats.migrate(family, "-100500");
  assert.deepEqual(
    chats.list().map(({ chatId, activatedAt }) => [chatId, activatedAt]),
    [
      ["-600", "2026-12-20T10:00:00.000Z"],
      ["-100500", "2026-01-01T10:00:00.000Z"],
    ],
  );
  assert.deepEqual(chooseTourChat(chats.list(), isTelegramGroup), friends);
  assert.equal(chats.isActive({ channel: "telegram", chatId: "-100500" }), true);
  assert.equal(chats.isActive(family), false);

  // Listed in the settings only: the list holds the old id, so the new one is
  // written down, or the bot would stop listening in the upgraded group.
  chats.migrate({ channel: "telegram", chatId: "-800" }, "-100800");
  assert.equal(chats.isActive({ channel: "telegram", chatId: "-100800" }), true);
  assert.deepEqual(
    chats.list().map(({ chatId }) => chatId).sort(),
    ["-100500", "-100800", "-600"],
  );
});

test("a request that waits while its chat gets a new id still does its step", () => {
  const { root, tours, at } = bench();
  const chats = createChatRegistry(root);
  chats.activate(family);
  const moved: Workspace = { channel: "telegram", chatId: "-100500" };

  tourAt(tours, "answers-with-sources");
  const asked = request();
  const next = request({ text: "/demo next" });
  tours.observe(event(asked, "received"));
  chats.migrate(family, moved.chatId);
  assert.deepEqual(tours.active()?.awaited, [tourMessageKey(asked)]);
  // The queue hands the request on under the new id of its chat.
  const answered = { ...asked, workspace: moved };
  assert.equal(tourMessageKey(answered), tourMessageKey(asked));
  assert.equal(tours.observe(event(answered, "handled"))?.step, 3);
  assert.equal(at(), "sealed-memory");

  // The same holds for a request to skip.
  tours.end();
  tours.start(moved);
  tours.markPosted({ workspace: moved, step: 1 });
  tours.requestSkip(moved, tourMessageKey(next));
  chats.migrate(moved, "-100900");
  const again: Workspace = { channel: "telegram", chatId: "-100900" };
  assert.equal(tours.skip(again, tourMessageKey(next))?.step, 2);
});
