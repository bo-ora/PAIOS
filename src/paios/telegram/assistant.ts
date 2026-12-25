import {
  ChatScope,
  type ChatMemory,
  type SaveResult,
  type ScopedMemory,
} from "../knowledge/chat-memory.js";
import { ConnectorError } from "../connector-error.js";
import type { MessageRole } from "../knowledge/message-sources.js";
import { isStorageFailure } from "../knowledge/storage-failure.js";
import {
  interruptible,
  type Transcription,
} from "../knowledge/transcription.js";
import type { Log } from "../logging.js";
import {
  ModelError,
  ModelLimitError,
  PaidCreditsError,
} from "../synthesis/model-error.js";
import {
  isMainModel,
  mainModels,
  modelForChat,
  type MainModel,
  type Models,
} from "../synthesis/select.js";
import {
  Grant,
  type Capability,
  type People,
  type Person,
} from "../people/people.js";
import { handleCalendar } from "../actions/calendar.js";
import type { CalendarProvider } from "../actions/calendar-provider.js";
import { handleEmail } from "../actions/email.js";
import type { EmailProvider } from "../actions/email-provider.js";
import { handlePermissions } from "../actions/permissions.js";
import { handleReminders } from "../actions/reminders.js";
import { searchWeb } from "../actions/web-search.js";
import type { WebSearchProvider } from "../actions/web-search-provider.js";
import { handleBriefTime } from "../brief/brief-time.js";
import { briefNotice, createMorningBrief } from "../brief/morning-brief.js";
import { createBriefSchedule } from "../brief/schedule.js";
import { createProfileStore, type ProfileStore } from "../profiles/entries.js";
import { createProfileLearner } from "../profiles/learner.js";
import { handleProfile } from "../profiles/profile-requests.js";
import { readPreferences, toProfileCitation } from "../profiles/trust.js";
import {
  ChartNotDrawnError,
  makeReport,
  ReportNotWrittenError,
} from "../reports/make-report.js";
import type { ChartPainter } from "../reports/paint-chart.js";
import { systemClock, type Clock } from "../scheduler/clock.js";
import { createReminderStore } from "../scheduler/reminders.js";
import {
  createScheduler,
  runScheduler,
  type Scheduler,
} from "../scheduler/scheduler.js";
import { localTime, systemTimeZone } from "../time-zone.js";
import { lastTourStep } from "../tour/steps.js";
import { createTourScheduler } from "../tour/tour-scheduler.js";
import {
  createTourStore,
  tourEventOf,
  tourMessageKey,
  type TourStore,
} from "../tour/tours.js";
import type { SuppliedPreferences } from "./ask.js";
import {
  captureMessage,
  notTranscribed,
  type CaptureResult,
} from "./capture.js";
import type { ChatRegistry } from "./chat-registry.js";
import { createDialogueStore, type DialogueStore } from "./dialogue.js";
import { importHistory, isImportRequest } from "./history-import.js";
import { createIntake } from "./intake.js";
import { isFreeText, parseIntent, type Intent } from "./intent.js";
import {
  converse,
  listRecent,
  summarize,
  summarizeTopic,
  viewRecord,
  viewSummarizeActions,
  type ChatContext,
  type ProcessedReply,
} from "./memory-tools.js";
import {
  parseCallbackPayload,
  workspaceKey,
  type InboundAttachment,
  type InboundMessage,
  type InboundUpdate,
  type MembershipChange,
  type MessagingProvider,
  type Workspace,
} from "./messaging.js";
import { createRequestLanes, type Finding } from "./request-lanes.js";
import {
  createRequestQueue,
  transcriptionLane,
  type AssistantRequestRow,
  type Kept,
  type RequestQueue,
} from "./request-queue.js";
import {
  createRequestInterpreter,
  RequestNotReadError,
  type AssistantRequest,
} from "./requests.js";
import {
  failureReason,
  isPassing,
  isRetryable,
  pause,
  pauseAfter,
  withRetry,
  type Sleep,
} from "./retry.js";
import { createSpool } from "./spool.js";

/**
 * Telegram assistant loop (ADR-0005, extended for Phase 3 and ADR-0009 §3-4).
 * Everything said in an active chat is stored; only a message addressed to the
 * bot gets one reply. Commands and fixed phrases are read by pattern, other
 * words by the request interpreter. Whatever is asked for runs only with a
 * grant for the person who asked. An update is acknowledged once the message, and
 * the request in it, are on the disk; request lanes answer afterwards. A crash at
 * any point repeats work rather than silently dropping it.
 */

/** The parts of the running assistant whose health can be asked for. */
export type AssistantPart = "bot" | "scheduler" | "store";

export interface AssistantDeps {
  dataRoot: string;
  tempRoot: string;
  provider: MessagingProvider;
  /** Which one serves a chat is up to the owner (ADR-0009 §6). */
  models: Models;
  /** The only way this module reads stored records (ADR-0009 §1). */
  memory: ChatMemory;
  /** Which chats the bot listens to; it hears nothing from any other. */
  chats: ChatRegistry;
  /** Who speaks and what they may do; also tells which private chat is the owner's. */
  people: People;
  /** What was learned about the trusted people; kept in the store by default. */
  profiles?: ProfileStore;
  /** Decides what "today" is and the dates of sources; the system zone by default. */
  timeZone?: string;
  dialogue?: DialogueStore;
  /** Without it recordings are stored and wait. */
  transcription?: Transcription;
  /** The owner's calendar; absent until the owner has signed in. */
  calendar?: CalendarProvider;
  /** The owner's email, read-only; absent until the owner has signed in. */
  email?: EmailProvider;
  /** Absent until the owner has chosen a tool that searches the web. */
  web?: WebSearchProvider;
  /** Turns charts into images; the library of ADR-0010 by default. */
  paint?: ChartPainter;
  log?: Log;
  /** Hears how a part is doing, whenever it has just been used. */
  health?: (part: AssistantPart, isWell: boolean) => void;
  /** What reminders go by; the clock of this machine by default. */
  clock?: Clock;
  /** Waits between two tries; replaced in tests. */
  sleep?: Sleep;
  /** Ends the loop: the answers being worked out are finished, no other begun. */
  signal?: AbortSignal;
  pollTimeoutSeconds?: number;
}

const helpReply = [
  "I capture and answer from your local knowledge base, and we can talk it through.",
  "",
  "Capture:",
  "• Send text (in grounded mode), a voice note, or a .md/.txt document.",
  "",
  "Recall & view:",
  "• 'recent', 'latest', 'my last voice note', 'what did I capture today' — list records (no model).",
  "• /show <id> — view a stored record in full. Tap 👁 View / 📝 Summarize on a confirmation or listing.",
  "• /summarize <id> (or 'summarize my recent notes') — summarize records.",
  "• 'summarize today', 'yesterday', 'this week', or 'last week' — summarize what was said in this chat.",
  "",
  "Ask & chat:",
  "• Ask a question, or /ask <question> — a source-backed grounded answer.",
  "• /assist (or /chat) — open conversation mode; /grounded — back to cited-only answers.",
  "  In grounded mode (default) a statement is captured; in assist mode it's a conversation.",
  "",
  "Reminders:",
  "• 'remind us at 18:00 to book the hotel' — I write in this chat at that time.",
  "• 'what reminders do we have?', 'cancel the hotel reminder' — list or cancel those of this chat.",
  "",
  "Calendar:",
  "• 'add dentist on 12 January at 09:30 for an hour' — I add it to the owner's calendar. Without a length it lasts one hour.",
  "",
  "Morning brief and email, for the owner's private chat:",
  "• Every morning I send today's events, new unread email, and the plans in your notes. 'send the brief at 06:45' changes the time.",
  "• 'any new email?' — I list who wrote and about what. I cannot send, change, or delete email, and I never list it in a group.",
  "",
  "Web:",
  "• 'find flights to Lyon on the internet' — I search the web, when the owner has turned that on, and list the pages apart from what this chat remembers. Your words leave this machine for that.",
  "",
  "Reports:",
  "• 'make a report on the Lyon trip', '… as a timeline', '… as slides', 'an overview of everything we discussed' — I send one HTML file made from this chat's memory, with its sources. It opens without a network connection.",
  "• 'chart our food spending' — I send an image made from the numbers in this chat's memory.",
  "",
  "What I learn about you:",
  "• I note lasting preferences of the owner and the trusted people, such as 'avoids window seats', and use them only in chats where nobody else is.",
  "• 'what do you know about my preferences?', 'forget that I avoid window seats' — see your own, or have one forgotten.",
  "",
  "Import:",
  "• Attach the result.json of a Telegram Desktop export and mention me with 'import this' — I remember that history in this chat. Only the owner may do it.",
  "",
  "People:",
  "• /permissions — what you may do. The owner can add a person's alias, or reply to a message of that person.",
  "• 'allow calendar and reminders for wife', 'forbid calendar for wife' — the owner changes what a person may do. In a reply to that person's message no name is needed.",
  "",
  "Model:",
  "• /model — which model serves this chat. The owner can add a name to change it.",
  "",
  "Tour:",
  "• /demo — in a group, I lead the owner through what I do, one small step at a time. /demo next skips a step, /demo stop ends the tour.",
  "",
  "In a group I remember what is said there and reply only when you mention me, reply to me, or name me in a command.",
].join("\n");

/**
 * What the chat of this message may read: its own memory, and in the owner's
 * private chat also the owner library.
 */
function memoryFor(workspace: Workspace, deps: AssistantDeps): ScopedMemory {
  return {
    memory: deps.memory,
    scope: ChatScope.of(workspace, {
      ownerLibrary: deps.people.identify(workspace.chatId).role === "owner",
    }),
  };
}

function refuse(capability: Capability): ProcessedReply {
  const name = `${capability.charAt(0).toUpperCase()}${capability.slice(1)}`;
  return {
    text: `${name} is not permitted for you. Only the owner can change that.`,
  };
}

/** Runs a tool with a grant for the person who asked, or refuses. */
async function withPermission<C extends Capability>(
  people: People,
  speaker: Person,
  capability: C,
  tool: (grant: Grant<C>) => ProcessedReply | Promise<ProcessedReply>,
): Promise<ProcessedReply> {
  const decision = people.authorize(speaker, capability);
  return decision instanceof Grant ? tool(decision) : refuse(capability);
}

async function handleCallback(
  message: InboundMessage,
  deps: AssistantDeps,
  speaker: Person,
  chat: ChatContext,
): Promise<ProcessedReply> {
  const callback = message.callback;
  if (callback !== undefined && deps.provider.answerCallback !== undefined) {
    // Only ends the button's spinner; an old tap can no longer be answered.
    await deps.provider.answerCallback(callback.callbackId).catch(() => undefined);
  }
  const payload =
    callback === undefined ? null : parseCallbackPayload(callback.payload);
  if (payload === null) {
    return { text: "That action is no longer available." };
  }
  const { action, recordId } = payload;
  return withPermission(deps.people, speaker, "ask", (grant) =>
    action === "view"
      ? viewRecord(grant, chat, recordId)
      : summarize(grant, chat, { recordId }, message.timestamp),
  );
}

/** One's own permissions; those of others are for whoever manages them. */
function showPermissions(
  { people }: AssistantDeps,
  speaker: Person,
  { mentions = [], repliedToId }: InboundMessage,
  named: string | undefined,
): ProcessedReply | Promise<ProcessedReply> {
  const list = (person: Person): string =>
    people.capabilitiesOf(person).join(", ") || "nothing";
  const id =
    named === undefined
      ? repliedToId
      : mentions.find(({ text }) => text === named)?.id;
  if (named === undefined && (id === undefined || speaker.role !== "owner")) {
    return { text: `You may: ${list(speaker)}.` };
  }
  return withPermission(people, speaker, "manage permissions", () => {
    const person =
      id === undefined ? people.named(named ?? "") : people.identify(id);
    return {
      text:
        person === undefined
          ? "The settings list no person by that name."
          : `${person.name} may: ${list(person)}.`,
    };
  });
}

export function modelOf(
  { chatId, channel }: Workspace,
  deps: Pick<AssistantDeps, "models" | "chats" | "people">,
): MainModel {
  return modelForChat(deps.models.main, {
    chosen: deps.chats.modelOf({ channel, chatId }),
    isOwnersPrivate: deps.people.identify(chatId).role === "owner",
  });
}

const modelCommands = `Send ${mainModels.map((name) => `/model ${name}`).join(", ")}.`;

/** Shows which model serves the chat; only the owner may change it. */
function showOrChooseModel(
  deps: AssistantDeps,
  speaker: Person,
  { workspace }: InboundMessage,
  choice: string | undefined,
): ProcessedReply | Promise<ProcessedReply> {
  if (choice === undefined) {
    return { text: `The model of this chat is: ${modelOf(workspace, deps)}.` };
  }
  const isBriefed = deps.people.identify(workspace.chatId).role === "owner";
  return withPermission(deps.people, speaker, "manage permissions", (grant) => {
    if (!isMainModel(choice)) {
      return { text: `I know these models: ${mainModels.join(", ")}.` };
    }
    deps.chats.chooseModel(grant, workspace, choice);
    return {
      text:
        choice === "local"
          ? "The model of this chat is now: local. Its text stays on this machine."
          : `The model of this chat is now: ${choice}. The questions asked here, and the stored text needed to answer them, leave this machine and go to the provider of that subscription.${isBriefed ? ` ${briefNotice}` : ""} Send /model local to end this.`,
    };
  });
}

/** Tells a person why the model gave no answer, without its own words. */
function explainModelFailure(error: unknown, timeZone: string): string {
  if (error instanceof ModelLimitError) {
    return error.resetsAt === undefined
      ? "the usage limit of the model is reached, and when it resets is unknown."
      : `the usage limit of the model is reached. It resets at ${localTime(error.resetsAt, timeZone)} (${timeZone}).`;
  }
  if (error instanceof PaidCreditsError) {
    return "I stopped using the model because it began to spend paid usage credits. The owner can choose another model, or restart me to use it again.";
  }
  return "the model is unavailable or gave no usable answer.";
}

function profilesOf(deps: AssistantDeps): ProfileStore {
  return deps.profiles ?? createProfileStore(deps.dataRoot);
}

/** What somebody else wrote tells nothing about the person who passed it on. */
function attribute(
  message: InboundMessage,
  recordId: string | undefined,
  deps: AssistantDeps,
): void {
  if (message.forwarded === true && recordId !== undefined) {
    profilesOf(deps).exclude(recordId);
  }
}

/** Stores the message as it was written, the bot's name included. */
function saveMessage(
  message: InboundMessage & { text: string },
  role: MessageRole,
  deps: AssistantDeps,
  chat: ScopedMemory,
): SaveResult {
  const saved = chat.memory.save(chat.scope, {
    messageId: message.messageId,
    text: message.text,
    sentAt: message.timestamp,
    authorId: message.senderId,
    ...(message.senderName === undefined
      ? {}
      : { authorName: message.senderName }),
    role,
  });
  attribute(message, saved.record.id, deps);
  return saved;
}

function hasText(
  message: InboundMessage,
): message is InboundMessage & { text: string } {
  return message.text !== undefined && message.text.trim().length > 0;
}

/** Runs the capture; a download is tried again while the network is away. */
async function captured(
  message: InboundMessage,
  deps: AssistantDeps,
  transcription?: Transcription,
): Promise<CaptureResult> {
  const { provider, sleep, signal } = deps;
  const result = await captureMessage(message, {
    dataRoot: deps.dataRoot,
    tempRoot: deps.tempRoot,
    provider: {
      downloadAttachment: (attachment) =>
        withRetry(() => provider.downloadAttachment(attachment), {
          sleep,
          signal,
        }),
    },
    ...(transcription === undefined ? {} : { transcription }),
  });
  attribute(message, result.recordId, deps);
  return result;
}

/** A shared chat remembers the caption of an attachment that was not kept. */
function keepCaption(
  message: InboundMessage,
  result: CaptureResult,
  deps: AssistantDeps,
  chat: ScopedMemory,
): void {
  if (
    result.recordId === undefined &&
    message.chatType === "shared" &&
    hasText(message)
  ) {
    saveMessage(message, "statement", deps, chat);
  }
}

/**
 * Captures an attachment, or in a private chat a note, while its sender waits.
 * Throws when a file cannot be fetched now and `triesAgain` says it will be
 * tried again.
 */
async function capture(
  message: InboundMessage,
  deps: AssistantDeps,
  chat: ScopedMemory,
  triesAgain = false,
): Promise<CaptureResult> {
  const result = await captured(message, deps, deps.transcription);
  if (triesAgain && result.unreachable !== undefined) {
    throw result.unreachable;
  }
  keepCaption(message, result, deps, chat);
  return result;
}

/** How long a file nobody waits for is tried again. */
const fetchFileForMilliseconds = 24 * 60 * 60 * 1_000;

/** How long a person waits for a file they sent before being told. */
const awaitFileForMilliseconds = 10 * 60 * 1_000;

function isYoungerThan(milliseconds: number, createdAt: string): boolean {
  return Date.now() - Date.parse(createdAt) < milliseconds;
}

/** Fetches and stores a file nobody addressed to the bot, without a reply. */
async function observeFile(
  message: InboundMessage,
  createdAt: string,
  deps: AssistantDeps,
  queue: RequestQueue,
): Promise<Finding> {
  const result = await captured(message, deps);
  if (
    result.unreachable !== undefined &&
    isYoungerThan(fetchFileForMilliseconds, createdAt)
  ) {
    throw result.unreachable;
  }
  keepCaption(message, result, deps, memoryFor(message.workspace, deps));
  if (
    result.recordId !== undefined &&
    result.status === "captured" &&
    message.kind !== "document" &&
    deps.transcription !== undefined
  ) {
    queue.add({
      kind: "transcription",
      recordId: result.recordId,
      workspace: message.workspace,
    });
  }
  return {
    outcome: result.status === "failed" ? "failed" : "handled",
    ...(result.failure === undefined ? {} : { reason: result.failure }),
  };
}

/** Stores a text; a private statement as the note its confirmation names. */
async function keep(
  message: InboundMessage & { text: string },
  role: MessageRole,
  deps: AssistantDeps,
  chat: ScopedMemory,
): Promise<Kept> {
  if (role === "statement" && message.chatType === "private") {
    const { recordId, message: confirmation } = await capture(
      message,
      deps,
      chat,
    );
    return {
      ...(recordId === undefined ? {} : { recordId }),
      confirmation,
      role,
    };
  }
  const { record } = saveMessage(message, role, deps, chat);
  return { recordId: record.id, confirmation: "Noted.", role };
}

function confirm(
  recordId: string,
  text: string,
  chat: ChatContext,
): ProcessedReply {
  chat.store.setLastRecordId(chat.key, recordId);
  return { text, actions: viewSummarizeActions(recordId) };
}

function toursOf(deps: AssistantDeps): TourStore {
  return createTourStore(deps.dataRoot, deps.clock ?? systemClock);
}

const noTour = "No tour is running. Send /demo in a group to start one.";

/**
 * Starts the guided tour, skips its current step, or ends it, for the owner
 * alone. It only changes what the store says of the tour: the step itself is
 * posted by the tour's scheduler, so a start or a skip has no words of its own.
 */
function runTour(
  action: Extract<Intent, { kind: "demo" }>["action"],
  message: InboundMessage,
  deps: AssistantDeps,
  speaker: Person,
): ProcessedReply {
  const decision = deps.people.authorize(speaker, "manage permissions");
  if (!(decision instanceof Grant) || speaker.role !== "owner") {
    return { text: "Only the owner can start, skip, or end the tour." };
  }
  const { workspace, chatType } = message;
  const tours = toursOf(deps);
  // A tour belongs to a chat, not to one of its topics.
  const chat: Workspace = {
    channel: workspace.channel,
    chatId: workspace.chatId,
  };
  if (action === "stop") {
    return {
      text: tours.end()
        ? "The tour is over. I am a silent observer here again. Send /demo in a group to start it anew."
        : noTour,
    };
  }
  if (action === "next") {
    const tour = tours.active();
    if (tour === undefined) {
      return { text: noTour };
    }
    if (tour.workspace.chatId !== chat.chatId) {
      return {
        text: "The tour is held in another chat. Send /demo next there, or /demo stop to end it.",
      };
    }
    if (tour.step >= lastTourStep) {
      return { text: "The tour has no further step to skip to." };
    }
    // Only the step that was shown when this command arrived is skipped, and
    // once: by now the tour may have moved on by itself, and the step that is
    // current then was not the one meant. That step is posted without words
    // from here.
    tours.skip(chat, tourMessageKey(message));
    return { text: "" };
  }
  if (chatType === "private") {
    return {
      text: "The tour belongs in a group. Send /demo in a group that I am in.",
    };
  }
  if (!deps.chats.isActive(chat)) {
    return {
      text: "I do not listen to this chat, so I cannot hold the tour here.",
    };
  }
  tours.start(chat);
  return { text: "" };
}

/** Runs what a pattern recognized; none of it needed a model to be read. */
function runIntent(
  intent: Exclude<Intent, { kind: "capture" }>,
  message: InboundMessage,
  deps: AssistantDeps,
  speaker: Person,
  chat: ChatContext,
): ProcessedReply | Promise<ProcessedReply> {
  switch (intent.kind) {
    case "help":
      return { text: helpReply };
    case "set-mode":
      chat.store.setMode(chat.key, intent.mode);
      return {
        text:
          intent.mode === "assist"
            ? "🗣 Assist mode on for this chat — I'll converse openly but won't claim personal facts without checking your notes. Send /grounded to switch back."
            : "📚 Grounded mode on — I'll answer only from your cited records and refuse otherwise.",
      };
    case "permissions":
      return showPermissions(deps, speaker, message, intent.person);
    case "model":
      return showOrChooseModel(deps, speaker, message, intent.choice);
    case "demo":
      return runTour(intent.action, message, deps, speaker);
    case "inspect":
      return withPermission(deps.people, speaker, "ask", (grant) =>
        viewRecord(grant, chat, intent.recordId),
      );
    case "recall":
      return withPermission(deps.people, speaker, "ask", (grant) =>
        listRecent(grant, chat, intent),
      );
    case "summarize":
      return withPermission(deps.people, speaker, "ask", (grant) =>
        summarize(grant, chat, intent, message.timestamp),
      );
    case "ask":
      return withPermission(deps.people, speaker, "ask", (grant) =>
        converse(grant, chat, intent.question),
      );
  }
}

/** What a person is told when a model could not read their words. */
function notRead(error: unknown, chat: ChatContext): ProcessedReply {
  if (!(error instanceof RequestNotReadError)) {
    throw error;
  }
  return {
    text: `I could not read that as a request: ${explainModelFailure(error.cause, chat.timeZone)} I only stored your message.`,
    failure: failureReason(error.cause ?? error),
  };
}

/** The id of the update stays the same when the chat gets a new one. */
function sourceOf({ cursor, messageId }: InboundMessage): string {
  return `${cursor}/${messageId}`;
}

/** Adds an event to the owner's calendar. */
function runCalendar(
  words: string,
  message: InboundMessage,
  deps: AssistantDeps,
  speaker: Person,
  chat: ChatContext,
): Promise<ProcessedReply> {
  const { calendar, sleep, signal } = deps;
  return withPermission(deps.people, speaker, "calendar", async (grant) => {
    try {
      return await handleCalendar(
        grant,
        {
          words,
          source: sourceOf(message),
          channel: message.workspace.channel,
          sentAt: message.timestamp,
        },
        {
          ...(calendar === undefined ? {} : { calendar }),
          synthesis: chat.synthesis,
          clock: deps.clock ?? systemClock,
          timeZone: chat.timeZone,
          retry: { sleep, signal },
        },
      );
    } catch (error) {
      return notRead(error, chat);
    }
  });
}

/** Searches the web, and what the chat remembers if the person may ask about it. */
function runWebSearch(
  words: string,
  deps: AssistantDeps,
  speaker: Person,
  chat: ChatContext,
): Promise<ProcessedReply> {
  const { web, people } = deps;
  return withPermission(people, speaker, "web search", async (grant) => {
    if (web === undefined) {
      return {
        text: "Web search is not set up. The owner can turn it on in the settings.",
      };
    }
    const ask = people.authorize(speaker, "ask");
    try {
      return {
        text: await searchWeb(grant, words, {
          web,
          synthesis: chat.synthesis,
          timeZone: chat.timeZone,
          ...(ask instanceof Grant ? { remembered: { grant: ask, chat } } : {}),
        }),
      };
    } catch (error) {
      if (!(error instanceof ModelError || error instanceof ConnectorError)) {
        throw error;
      }
      return {
        text: `I could not finish the web search: ${explainModelFailure(error, chat.timeZone)}`,
        failure: failureReason(error),
      };
    }
  });
}

/** Makes a report from what the chat remembers, so it needs `ask` as well. */
function runReport(
  words: string,
  deps: AssistantDeps,
  speaker: Person,
  chat: ChatContext,
): Promise<ProcessedReply> {
  const { people } = deps;
  return withPermission(people, speaker, "reports", (grant) =>
    withPermission(people, speaker, "ask", async (ask) => {
      try {
        return await makeReport(grant, words, {
          remembered: { grant: ask, chat },
          synthesis: chat.synthesis,
          timeZone: chat.timeZone,
          ...(deps.paint === undefined ? {} : { paint: deps.paint }),
        });
      } catch (error) {
        if (error instanceof ChartNotDrawnError) {
          return {
            text: "I have the numbers for the chart, but could not draw it.",
            failure: failureReason(error),
          };
        }
        if (!(error instanceof ReportNotWrittenError)) {
          return notRead(error, chat);
        }
        return {
          text: `I could not make the report: ${explainModelFailure(error.cause, chat.timeZone)}`,
          failure: failureReason(error.cause),
        };
      }
    }),
  );
}

/** Sets, lists, or cancels reminders of the chat the message came from. */
function runReminders(
  words: string,
  message: InboundMessage,
  deps: AssistantDeps,
  speaker: Person,
  chat: ChatContext,
): Promise<ProcessedReply> {
  return withPermission(deps.people, speaker, "reminders", async (grant) => {
    try {
      const text = await handleReminders(
        grant,
        {
          words,
          source: sourceOf(message),
          workspace: message.workspace,
          authorId: message.senderId,
          sentAt: message.timestamp,
        },
        {
          reminders: createReminderStore(deps.dataRoot),
          synthesis: chat.synthesis,
          clock: deps.clock ?? systemClock,
          timeZone: chat.timeZone,
        },
      );
      return { text };
    } catch (error) {
      return notRead(error, chat);
    }
  });
}

/** Lists the owner's unread email, never into a shared chat. */
function runEmail(
  message: InboundMessage,
  deps: AssistantDeps,
  speaker: Person,
): Promise<ProcessedReply> {
  const { email, sleep, signal } = deps;
  return withPermission(deps.people, speaker, "email", (grant) =>
    handleEmail(
      grant,
      { isPrivate: message.chatType === "private" },
      {
        ...(email === undefined ? {} : { email }),
        clock: deps.clock ?? systemClock,
        retry: { sleep, signal },
      },
    ),
  );
}

/** Takes in the attached export, for this chat only. */
function runImport(
  message: InboundMessage & { attachment: InboundAttachment },
  deps: AssistantDeps,
  speaker: Person,
  chat: ChatContext,
): Promise<ProcessedReply> {
  const { provider, sleep, signal } = deps;
  return withPermission(deps.people, speaker, "import", (grant) =>
    message.forwarded === true
      ? {
          text: "I do not import a forwarded file. Please attach it yourself and ask me to import it.",
        }
      : importHistory(grant, message.attachment, {
          memory: chat.memory,
          scope: chat.scope,
          timeZone: chat.timeZone,
          provider,
          retry: { sleep, signal },
        }),
  );
}

/** Tells or changes when the morning brief comes. */
function runBriefTime(
  words: string,
  message: InboundMessage,
  deps: AssistantDeps,
  speaker: Person,
  chat: ChatContext,
): Promise<ProcessedReply> {
  return withPermission(deps.people, speaker, "manage permissions", async (grant) => {
    if (deps.people.identify(message.workspace.chatId).role !== "owner") {
      return {
        text: "The morning brief belongs to your private chat with me. Please ask me there.",
      };
    }
    try {
      return {
        text: await handleBriefTime(grant, words, {
          schedule: createBriefSchedule(deps.dataRoot),
          synthesis: chat.synthesis,
          clock: deps.clock ?? systemClock,
          timeZone: chat.timeZone,
        }),
      };
    } catch (error) {
      return notRead(error, chat);
    }
  });
}

/** Shows the speaker's own profile, or forgets an entry of it. */
function runProfile(
  words: string,
  message: InboundMessage,
  deps: AssistantDeps,
  speaker: Person,
  chat: ChatContext,
): Promise<ProcessedReply> {
  return withPermission(deps.people, speaker, "ask", async (grant) => {
    try {
      return {
        text: await handleProfile(
          grant,
          { words, workspace: message.workspace },
          {
            profiles: profilesOf(deps),
            people: deps.people,
            provider: deps.provider,
            synthesis: chat.synthesis,
            timeZone: chat.timeZone,
          },
        ),
      };
    } catch (error) {
      return notRead(error, chat);
    }
  });
}

/** What may be used in answers here; looked up anew for every one of them. */
async function preferencesFor(
  asker: Person,
  workspace: Workspace,
  deps: AssistantDeps,
  timeZone: string,
): Promise<SuppliedPreferences | undefined> {
  const entries = await readPreferences(
    { workspace, isLocal: modelOf(workspace, deps) === "local" },
    { people: deps.people, provider: deps.provider, profiles: profilesOf(deps) },
  );
  return entries.length === 0
    ? undefined
    : {
        asker: asker.name,
        entries: entries.map(({ recordId, person, text }) => ({
          recordId,
          person,
          text,
        })),
        citations: entries.map((entry) =>
          toProfileCitation(entry, workspace, timeZone),
        ),
      };
}

/** Has a model read a stored message, then does what was asked. */
async function runFreeText(
  words: string,
  kept: Kept & { recordId: string },
  message: InboundMessage,
  deps: AssistantDeps,
  speaker: Person,
  chat: ChatContext,
): Promise<ProcessedReply> {
  let request: AssistantRequest;
  try {
    request = await createRequestInterpreter(chat.synthesis).read(words);
  } catch (error) {
    const reply = notRead(error, chat);
    return kept.role === "statement"
      ? {
          ...reply,
          ...confirm(
            kept.recordId,
            `${kept.confirmation}\n\n${reply.text}`,
            chat,
          ),
        }
      : reply;
  }

  const isStatement =
    request.kind === "remember" && chat.store.getMode(chat.key) === "grounded";
  chat.memory.setRole(
    chat.scope,
    kept.recordId,
    isStatement ? "statement" : "request",
  );
  if (isStatement) {
    return confirm(kept.recordId, kept.confirmation, chat);
  }
  if (request.kind === "model") {
    // A misreading must not send a chat to a cloud, so words change nothing.
    return withPermission(deps.people, speaker, "manage permissions", () => ({
      text: `The model of this chat is: ${modelOf(message.workspace, deps)}. ${modelCommands}`,
    }));
  }
  if (request.kind === "brief") {
    return runBriefTime(words, message, deps, speaker, chat);
  }
  if (request.kind === "profile") {
    return runProfile(words, message, deps, speaker, chat);
  }
  if (request.kind === "tool" && request.capability === "email") {
    return runEmail(message, deps, speaker);
  }
  if (request.kind === "tool" && request.capability === "reminders") {
    return runReminders(words, message, deps, speaker, chat);
  }
  if (request.kind === "tool" && request.capability === "calendar") {
    return runCalendar(words, message, deps, speaker, chat);
  }
  if (request.kind === "tool" && request.capability === "web search") {
    return runWebSearch(words, deps, speaker, chat);
  }
  if (request.kind === "tool" && request.capability === "manage permissions") {
    return withPermission(
      deps.people,
      speaker,
      request.capability,
      (grant) => ({
        text: handlePermissions(
          grant,
          {
            words,
            isForwarded: message.forwarded === true,
            mentions: message.mentions ?? [],
            repliedToId: message.repliedToId,
          },
          deps.people,
        ),
      }),
    );
  }
  if (request.kind === "tool" && request.capability === "import") {
    return withPermission(deps.people, speaker, "import", () => ({
      text: "To import a history, export this chat in Telegram Desktop as JSON, attach its result.json here, and mention me in the caption with 'import this'.",
    }));
  }
  if (request.kind === "tool") {
    // Reports are the only tool left.
    return runReport(words, deps, speaker, chat);
  }
  return withPermission(deps.people, speaker, "ask", (grant) => {
    if (request.kind !== "summarize") {
      return converse(grant, chat, words);
    }
    const { period } = request;
    return period === undefined
      ? summarizeTopic(grant, chat, words)
      : summarize(grant, chat, { recent: { period } }, message.timestamp);
  });
}

/**
 * How a text is kept before a model sees it. Until one has read the message, its
 * form tells a statement from a request.
 */
function keepRequest(
  message: InboundMessage & { text: string },
  deps: AssistantDeps,
): Promise<Kept> {
  const mode = deps.dialogue?.getMode(workspaceKey(message.workspace));
  const isStatement =
    message.forwarded === true ||
    (parseIntent(message).kind === "capture" && mode !== "assist");
  return keep(
    message,
    isStatement ? "statement" : "request",
    deps,
    memoryFor(message.workspace, deps),
  );
}

const onlyStored =
  "This message was forwarded, so I only stored it. To have me do something, please write to me yourself.";

/**
 * Answers a message addressed to the bot, which `kept` says is stored already.
 * With `triesAgain` it throws when a file cannot be fetched now.
 */
export async function processMessage(
  message: InboundMessage,
  deps: AssistantDeps,
  kept?: Kept,
  triesAgain = false,
): Promise<ProcessedReply> {
  const speaker = deps.people.meet(message.senderId);
  const model = modelOf(message.workspace, deps);
  const timeZone = deps.timeZone ?? systemTimeZone();
  const chat: ChatContext = {
    ...memoryFor(message.workspace, deps),
    key: workspaceKey(message.workspace),
    store: deps.dialogue ?? createDialogueStore(),
    synthesis: deps.models.providers[model],
    timeZone,
    preferences: (asker) =>
      preferencesFor(asker, message.workspace, deps, timeZone),
  };
  chat.store.servedBy(chat.key, model);

  if (message.kind === "callback") {
    return handleCallback(message, deps, speaker, chat);
  }

  if (isImportRequest(message)) {
    return runImport(message, deps, speaker, chat);
  }

  // Somebody else wrote it, so it is something to remember and not an order.
  const isForwarded = message.forwarded === true;
  const intent: Intent = isForwarded
    ? { kind: "capture" }
    : parseIntent(message);
  if (message.kind === "text" && hasText(message)) {
    const stored = kept ?? (await keepRequest(message, deps));
    const { recordId } = stored;
    if (recordId === undefined) {
      return { text: stored.confirmation };
    }
    if (isForwarded) {
      return confirm(recordId, `${stored.confirmation}\n\n${onlyStored}`, chat);
    }
    if (isFreeText(message, intent)) {
      const words = message.prompt ?? message.text;
      return runFreeText(
        words,
        { ...stored, recordId },
        message,
        deps,
        speaker,
        chat,
      );
    }
  }
  if (intent.kind !== "capture") {
    return runIntent(intent, message, deps, speaker, chat);
  }

  const result = await capture(message, deps, chat, triesAgain);
  return {
    ...(result.recordId === undefined
      ? { text: result.message }
      : confirm(result.recordId, result.message, chat)),
    ...(result.failure === undefined ? {} : { failure: result.failure }),
  };
}

/**
 * Whether the bot listens to this message's chat. The owner speaking to the bot
 * in a chat it does not know activates it: the notice that the owner added the
 * bot may have been missed.
 */
function listensTo(message: InboundMessage, deps: AssistantDeps): boolean {
  const { workspace, chatType, senderId, addressed } = message;
  const isOwner = (id: string): boolean =>
    deps.people.identify(id).role === "owner";
  if (chatType === "private" && isOwner(workspace.chatId)) {
    return true;
  }
  if (deps.chats.isActive(workspace)) {
    return true;
  }
  if (chatType === "shared" && addressed && isOwner(senderId)) {
    deps.chats.activate(workspace);
    return true;
  }
  return false;
}

/** Only the owner may bring the bot into a chat that the settings do not list. */
function handleMembership(
  update: MembershipChange,
  deps: AssistantDeps,
  queue: RequestQueue,
): string {
  const { workspace, change, actorId } = update;
  if (change === "added" && deps.people.identify(actorId).role === "owner") {
    deps.chats.activate(workspace);
    return "activated";
  }
  deps.chats.deactivate(workspace);
  if (change === "removed") {
    return "removed";
  }
  if (deps.chats.isActive(workspace)) {
    return "listed";
  }
  queue.add({ kind: "leave", workspace, cursor: update.cursor });
  return "leaving";
}

/** Leaves, unless the owner has wanted the bot there since. */
async function leave(
  workspace: Workspace,
  { chats, provider, sleep, signal }: AssistantDeps,
): Promise<Finding> {
  if (chats.isActive(workspace)) {
    return { outcome: "active" };
  }
  try {
    await withRetry(() => provider.leaveChat(workspace), { sleep, signal });
    return { outcome: "left" };
  } catch (error) {
    if (isRetryable(error)) {
      throw error;
    }
    return { outcome: "error", reason: failureReason(error) };
  }
}

/** Whether the bot answers, rather than only remembers. */
function wantsReply(message: InboundMessage): boolean {
  return (
    message.addressed &&
    message.edited !== true &&
    // A sticker or an uncaptioned photo says nothing to answer in a group.
    !(message.kind === "unsupported" && message.chatType === "shared")
  );
}

/**
 * Stores a message without a model call or the network, and queues what is left
 * to do. Storing it again, after a crash, changes nothing. Returns the outcome
 * when nothing is left.
 */
async function storeMessage(
  message: InboundMessage,
  deps: AssistantDeps,
  queue: RequestQueue,
): Promise<string | undefined> {
  if (!listensTo(message, deps)) {
    return "ignored";
  }
  deps.people.meet(message.senderId);
  if (wantsReply(message)) {
    // The text first: a request without its message could not be answered.
    const kept =
      message.kind === "text" && hasText(message)
        ? await keepRequest(message, deps)
        : undefined;
    queue.add({
      kind: "message",
      message,
      ...(kept === undefined ? {} : { kept }),
    });
    return undefined;
  }
  const chat = memoryFor(message.workspace, deps);
  if (message.edited === true) {
    // An edit only changes what is already stored.
    if (hasText(message)) {
      chat.memory.edit(chat.scope, message);
    }
  } else if (message.kind === "text") {
    if (hasText(message)) {
      saveMessage(message, "statement", deps, chat);
    }
  } else if (message.kind !== "unsupported") {
    queue.add({ kind: "message", message });
    return undefined;
  }
  return "handled";
}

/**
 * Whether a message addressed to the bot is a request that can do a step of
 * the tour: words of the owner's own, or one of the kinds a step asks for (a
 * question, a summary; a reminder, a chart and a report are free text). A
 * fixed command such as /start or /help, a tapped button, and a file are not:
 * pressing Start in the private chat must not pass for asking there.
 */
function isTourRequest(message: InboundMessage, intent: Intent): boolean {
  return (
    message.kind === "text" &&
    (isFreeText(message, intent) ||
      intent.kind === "ask" ||
      intent.kind === "summarize")
  );
}

/**
 * Tells the tour what the owner did: `received` when a message is stored,
 * `handled` when its request was answered. The tour's own commands are never
 * told as doing a step, and no other fixed command or tapped button is; a
 * `/demo next` is only noted when it arrives, with the step it then means.
 * Returns whether the tour moved on.
 */
function tellTour(
  message: InboundMessage,
  phase: "received" | "handled",
  deps: AssistantDeps,
): boolean {
  const owner = deps.people.owner();
  if (owner === undefined) {
    return false;
  }
  const intent = parseIntent(message);
  const event = tourEventOf(message, owner.id, phase);
  if (event === undefined) {
    return false;
  }
  const isRequest =
    event.kind === "request-received" || event.kind === "request-handled";
  if (intent.kind === "demo") {
    if (intent.action === "next" && event.kind === "request-received") {
      toursOf(deps).requestSkip(
        { channel: event.workspace.channel, chatId: event.workspace.chatId },
        event.message,
      );
    }
    return false;
  }
  if (isRequest && !isTourRequest(message, intent)) {
    return false;
  }
  return toursOf(deps).observe(event) !== undefined;
}

const wentWrong =
  "Something went wrong handling that message; please try again.";

/** Does what a request asks for. Throws only when a later try may succeed. */
async function workOn(
  { work, createdAt }: AssistantRequestRow,
  deps: AssistantDeps,
  queue: RequestQueue,
): Promise<Finding> {
  if (work.kind === "leave") {
    return leave(work.workspace, deps);
  }
  if (work.kind === "transcription") {
    try {
      const result = await deps.transcription?.run(work.recordId);
      return result?.record.state === "ready"
        ? { outcome: "handled" }
        : { outcome: "failed", reason: notTranscribed };
    } catch (error) {
      if (isPassing(error)) {
        throw error;
      }
      return { outcome: "error", reason: failureReason(error) };
    }
  }
  const { message, kept } = work;
  if (!wantsReply(message)) {
    return observeFile(message, createdAt, deps, queue);
  }
  try {
    const { failure, ...reply } = await processMessage(
      message,
      deps,
      kept,
      isYoungerThan(awaitFileForMilliseconds, createdAt),
    );
    if (failure !== undefined) {
      return { outcome: "error", reason: failure, reply };
    }
    // A reply needs words or a file: an empty one is not sent.
    return reply.text.length === 0 && reply.file === undefined
      ? { outcome: "handled" }
      : { outcome: "handled", reply };
  } catch (error) {
    if (isPassing(error)) {
      throw error;
    }
    const text =
      error instanceof ModelError
        ? `I could not answer: ${explainModelFailure(error, deps.timeZone ?? systemTimeZone())}`
        : wentWrong;
    return { outcome: "error", reason: failureReason(error), reply: { text } };
  }
}

interface Assistant {
  /**
   * Polls once and makes what came safe; the answers follow by themselves.
   * The poll waits as long as usual for a message unless told otherwise.
   */
  round(pollSeconds?: number): Promise<number>;
  /** Resolves when every answer that can be given now has been. */
  idle(): Promise<void>;
  /** Send what falls due by itself; none waits for another. */
  schedulers: Scheduler[];
}

function assemble(given: AssistantDeps): Assistant {
  const { provider, signal, transcription } = given;
  const deps = {
    ...given,
    dialogue: given.dialogue ?? createDialogueStore(),
    ...(transcription === undefined || signal === undefined
      ? {}
      : { transcription: interruptible(transcription, signal) }),
  };
  const log: Log = (event) => deps.log?.(event);
  const queue = createRequestQueue(deps.dataRoot);
  const spool = createSpool(deps.dataRoot);
  const reminders = createReminderStore(deps.dataRoot);
  const clock = deps.clock ?? systemClock;
  const timeZone = deps.timeZone ?? systemTimeZone();
  const tours = toursOf(deps);

  /**
   * The message is safe by now, so nothing the tour does may count against it:
   * only a store that is away is passed on. When a message is stored, that
   * leaves the update to be taken in again. When a request was handled, the
   * note is tried again a few times (see `finished` below); a store that stays
   * away longer leaves the step open, and the owner moves on with /demo next.
   */
  function noteForTour(
    message: InboundMessage,
    phase: "received" | "handled",
  ): boolean {
    try {
      return tellTour(message, phase, deps);
    } catch (error) {
      if (isStorageFailure(error)) {
        throw error;
      }
      log({ event: "tour", outcome: "error", reason: failureReason(error) });
      return false;
    }
  }

  let botName: string | undefined;
  const posting = createTourScheduler({
    tours,
    clock,
    provider,
    botName: () => botName,
    log,
  });
  /** Posts the step of the tour that is due; asks no model. */
  const tour: Scheduler = {
    async tick() {
      if (botName === undefined && provider.botName !== undefined) {
        try {
          // The name is asked for only when a step is to be written.
          if (tours.active()?.posted === false) {
            botName = await provider.botName();
          }
        } catch {
          // The step then shows no mention; the scheduler reports a store that is away.
        }
      }
      return posting.tick();
    },
  };

  async function store(update: InboundUpdate): Promise<void> {
    const report = (event: string, outcome: string, reason?: string): void =>
      log({
        event,
        workspace: workspaceKey(update.workspace),
        outcome,
        ...(reason === undefined ? {} : { reason }),
      });
    if (update.kind === "membership") {
      report("membership", handleMembership(update, deps, queue));
      return;
    }
    if (update.kind === "migration") {
      // Any failure stops here, before the acknowledgement: skipping the move
      // would cut the chat off from its memory.
      deps.chats.migrate(update.workspace, update.newChatId);
      queue.moveChat(update.workspace, update.newChatId);
      report("migration", "handled");
      return;
    }
    try {
      const outcome = await storeMessage(update, deps, queue);
      if (outcome !== undefined) {
        report("message", outcome);
      }
      if (outcome !== "ignored") {
        noteForTour(update, "received");
      }
    } catch (error) {
      if (isStorageFailure(error)) {
        throw error;
      }
      // The same update would fail again and must not hold up the others.
      spool.setAside(update);
      report("message", "error", failureReason(error));
      if (wantsReply(update)) {
        await provider
          .sendReply({ workspace: update.workspace, text: wentWrong })
          .catch(() => undefined);
      }
    }
  }

  /** Its ticks come often and always look into the store. */
  const reporting = (scheduler: Scheduler): Scheduler => ({
    async tick() {
      const isStoreThere = await scheduler.tick();
      deps.health?.("scheduler", true);
      deps.health?.("store", isStoreThere);
      return isStoreThere;
    },
  });

  const intake = createIntake({ spool, store, log });
  const lanes = createRequestLanes({
    queue,
    provider,
    work: (row) => workOn(row, deps, queue),
    serves: (lane) =>
      lane !== transcriptionLane || deps.transcription !== undefined,
    async finished({ work }, outcome) {
      if (work.kind !== "message" || !wantsReply(work.message)) {
        return;
      }
      const { message } = work;
      const isMoved =
        parseIntent(message).kind === "demo" ||
        (outcome === "handled" &&
          // The request is off the queue, so nothing brings this back: a store
          // that is busy just now is waited for here.
          (await withRetry(
            () => Promise.resolve().then(() => noteForTour(message, "handled")),
            { sleep: deps.sleep, signal },
          )));
      if (isMoved) {
        // The answer is out, so the step follows it without waiting for a tick.
        await tour.tick();
      }
    },
    log,
    retry: { sleep: deps.sleep, signal },
  });

  let isCaughtUp = deps.transcription === undefined;

  /** Starts the waiting work, once with what was left for a transcription. */
  function wake(): void {
    if (!isCaughtUp) {
      try {
        queue.addPendingTranscriptions();
        isCaughtUp = true;
      } catch (error) {
        // The lanes report a store that is away; the next round tries again.
        if (!isStorageFailure(error)) {
          throw error;
        }
      }
    }
    lanes.wake();
  }

  return {
    async round(pollSeconds = deps.pollTimeoutSeconds ?? 25) {
      if (await intake.drain()) {
        wake();
      }
      const updates = await provider.poll(pollSeconds, signal);
      deps.health?.("bot", true);
      if (updates.length > 0) {
        // The store may be back since the poll began.
        await intake.drain();
      }
      for (const update of updates) {
        await intake.take(update);
        await provider.acknowledge(update.cursor);
      }
      if (spool.size() === 0) {
        wake();
      }
      return updates.length;
    },
    idle: () => lanes.idle(),
    schedulers: [
      reporting(createScheduler({ reminders, clock, provider, log })),
      tour,
      createProfileLearner({
        profiles: profilesOf(deps),
        people: deps.people,
        // Whatever serves the chats, what is learned stays on this machine.
        synthesis: deps.models.providers.local,
        clock,
        log,
        ...(signal === undefined ? {} : { signal }),
      }),
      createMorningBrief({
        schedule: createBriefSchedule(deps.dataRoot),
        people: deps.people,
        sources: (workspace) => ({
          chat: { memory: deps.memory, scope: ChatScope.of(workspace) },
          workspace,
          reminders,
          forwarded: (recordIds) => profilesOf(deps).excluded(recordIds),
          synthesis: deps.models.providers[modelOf(workspace, deps)],
          ...(deps.calendar === undefined ? {} : { calendar: deps.calendar }),
          ...(deps.email === undefined ? {} : { email: deps.email }),
          timeZone,
          retry: { sleep: deps.sleep, signal },
        }),
        clock,
        timeZone,
        provider,
        log,
        ...(signal === undefined ? {} : { signal }),
      }),
    ],
  };
}

/** One poll, all the work that follows from it, and what is due by then. */
export async function runAssistantOnce(deps: AssistantDeps): Promise<number> {
  const assistant = assemble(deps);
  try {
    return await assistant.round();
  } finally {
    await assistant.idle();
    await Promise.all(assistant.schedulers.map((scheduler) => scheduler.tick()));
  }
}

/** Runs until told to stop. A failed poll is waited out, a refused one is not. */
export async function runAssistant(
  deps: AssistantDeps,
  control?: { stop?: () => boolean },
): Promise<void> {
  const assistant = assemble(deps);
  const { signal, sleep = pause } = deps;
  const isStopped = (): boolean =>
    signal?.aborted === true || control?.stop?.() === true;
  let failures = 0;
  // The first poll, and the first after a failure, does not wait for a message:
  // it tells at once whether there is a connection.
  let isConnected = false;
  // A poll may wait long, so what is due goes by a timer of its own.
  const ending = new AbortController();
  const isOver = AbortSignal.any([
    ending.signal,
    ...(signal === undefined ? [] : [signal]),
  ]);
  const ticking = assistant.schedulers.map((scheduler) =>
    runScheduler(scheduler, isOver),
  );
  try {
    while (!isStopped()) {
      try {
        await assistant.round(isConnected ? undefined : 0);
        isConnected = true;
        failures = 0;
      } catch (error) {
        if (signal?.aborted === true) {
          return;
        }
        if (!isRetryable(error)) {
          throw error;
        }
        failures += 1;
        isConnected = false;
        deps.health?.("bot", false);
        deps.log?.({
          event: "poll",
          outcome: "error",
          reason: failureReason(error),
        });
        await sleep(pauseAfter(error, failures), signal);
      }
    }
  } finally {
    ending.abort();
    await Promise.all([assistant.idle(), ...ticking]);
  }
}
