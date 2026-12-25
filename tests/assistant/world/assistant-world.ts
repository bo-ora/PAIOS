import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { startTour } from '../../../src/paios/assistant-process/commands.js';
import { claimInstance, type Instance } from '../../../src/paios/assistant-process/instance.js';
import type { FetchLike } from '../../../src/paios/http-fetch.js';
import type { AudioProcessingOptions } from '../../../src/paios/knowledge/audio-processing.js';
import type { AudioProcessRunner } from '../../../src/paios/knowledge/audio-normalizer.js';
import {
    ChatScope,
    createChatMemory,
    MissingChatIdentityError,
} from '../../../src/paios/knowledge/chat-memory.js';
import { createGoogleAuth } from '../../../src/paios/google/auth.js';
import { createGoogleCalendar } from '../../../src/paios/google/calendar.js';
import { createGmail } from '../../../src/paios/google/gmail.js';
import { createLogger } from '../../../src/paios/logging.js';
import {
    capabilities,
    createPeople,
    Grant,
    type Capability,
    type People,
} from '../../../src/paios/people/people.js';
import { createProfileStore, type ProfileStore } from '../../../src/paios/profiles/entries.js';
import { isTrustedChat } from '../../../src/paios/profiles/trust.js';
import { paintChart } from '../../../src/paios/reports/paint-chart.js';
import { setting } from '../../../src/paios/settings.js';
import type { ModelQuestion } from '../../../src/paios/synthesis/operations.js';
import { createClaudeCode } from '../../../src/paios/synthesis/claude-code.js';
import { createModels, mainModels, type MainModel } from '../../../src/paios/synthesis/select.js';
import type { ModelRunner } from '../../../src/paios/synthesis/subprocess.js';
import { runAssistantOnce, type AssistantDeps } from '../../../src/paios/telegram/assistant.js';
import { createChatRegistry } from '../../../src/paios/telegram/chat-registry.js';
import {
    defaultOllamaHost,
    defaultSynthesisModel,
    resolveModelConfig,
    resolveWebSearch,
} from '../../../src/paios/telegram/config.js';
import { createFileCursorStore } from '../../../src/paios/telegram/cursor-store.js';
import type { InboundUpdate } from '../../../src/paios/telegram/messaging.js';
import { spoolFolder } from '../../../src/paios/telegram/spool.js';
import { createTelegramProvider } from '../../../src/paios/telegram/telegram-provider.js';
import {
    tourStep,
    tourStepNamed,
    tourSteps,
    type TourStep,
    type TourStepName,
} from '../../../src/paios/tour/steps.js';
import { createTourStore } from '../../../src/paios/tour/tours.js';
import { createClaudeWebSearch } from '../../../src/paios/web/claude-web-search.js';
import { StepLog } from '../../support/step-log.js';
import { chatMemoryContract } from '../../paios/chat-memory-contract.js';
import {
    calendarHost,
    FakeGoogle,
    googleCredentials,
    mailHost,
    tokenHost,
    type GoogleEvent,
} from '../../paios/fake-google.js';
import {
    fakeBot,
    FakeTelegram,
    fakeToken,
    type FakeChat,
    type FakeSender,
    type SentDocument,
    type SentPhoto,
} from '../../paios/fake-telegram.js';
import {
    answeringCodex,
    claudeLimitReached,
    openWithModel,
    scriptedClaude,
    scriptedClaudeSearch,
    type FoundPage,
} from '../../paios/model-fakes.js';
import { FakeClock } from '../../paios/clock-contract.js';
import { modelProviderContract } from '../../paios/model-provider-contract.js';
import {
    fakeAudioOptions,
    inlineTranscription,
    jsonResponse,
    textBody,
    readByQuestionMark,
    wavBytes,
} from '../../paios/telegram-fakes.js';
import { recordMemory, type MemoryCall } from './memory-recorder.js';
import { recordPeople, type Decision } from './people-recorder.js';
import { recordProfiles, type ProfileRead, type ProfileRow } from './profile-story.js';
import {
    chartFrom,
    reportFrom,
    type ModelledChart,
    type Painting,
    type ReportedPart,
} from './report-story.js';

export const people = {
    owner: { id: 100, first_name: 'Owner' },
    wife: { id: 222, first_name: 'Wife' },
    /** Chose the owner's name for themselves. */
    guest: { id: 333, first_name: 'Owner' },
    stranger: { id: 999, first_name: 'Stranger' },
} satisfies Record<string, FakeSender>;

export const chats = {
    family: { id: -500, type: 'group' },
    private: { id: people.owner.id, type: 'private' },
    newGroup: { id: -900, type: 'group' },
    trip: { id: -700, type: 'group' },
} satisfies Record<string, FakeChat>;

/** A request for an event, and how the model reads it. */
export const dentist = {
    words: 'add dentist on 12 January at 09:30 for an hour',
    form: {
        action: 'add',
        title: 'dentist',
        date: '01-12',
        day_words: 'on 12 January',
        time: '09:30',
        time_words: 'at 09:30',
        length_words: 'for an hour',
    },
};

const chatNames = new Map([
    [String(chats.family.id), 'the family chat'],
    [String(chats.private.id), 'the private chat'],
    [String(chats.newGroup.id), 'the new group chat'],
    [String(chats.trip.id), 'the trip chat'],
]);

export function chatName(chatId: string): string {
    return chatNames.get(chatId) ?? `chat ${chatId}`;
}

/** A row of the store, read past the code under test. */
interface StoredRow {
    id: string;
    chatId: string | null;
    sourceType: string;
    role: string | null;
    text: string;
    authorId: string | null;
    authorName: string | null;
    sentAt: string | null;
    origin: string | null;
}

/** A reminder in the store, read past the code under test. */
interface ReminderRow {
    id: string;
    chatId: string;
    text: string;
    dueAt: string;
    state: string;
}

/** A change of permissions in the store, read past the code under test. */
interface PermissionChangeRow {
    personId: string;
    authorId: string;
    after: string;
}

/** The schedule of the morning brief, read past the code under test. */
interface BriefRow {
    time: string | null;
    lastDate: string;
}

/** The guided tour in the store, read past the code under test. */
export interface TourRow {
    chatId: string;
    step: number;
    posted: number;
}

/** What a command said in the terminal, and how it ended. */
interface TerminalRun {
    exitCode: number;
    stdout: string;
    stderr: string;
}

type ModelUse = 'reading' | 'writing';

/** What the code did during one When. */
export interface Happened {
    stored: StoredRow[];
    /** The words of the last voice message; empty when nobody has spoken. */
    spoken: string;
    /** Every row of the store, to look up what a reply points at. */
    rows: StoredRow[];
    activatedChats: number;
    sent: { chatId: string; text: string }[];
    files: SentDocument[];
    images: SentPhoto[];
    /** What the real painter was given and what it made of it. */
    paintings: Painting[];
    left: string[];
    memoryCalls: MemoryCall[];
    /** Host names of all requests except those to the Telegram Bot API. */
    requestedHosts: string[];
    /** What the model was asked for: to read a request, or to write a text. */
    modelUses: ModelUse[];
    /** Which model was given which input. */
    asks: { model: MainModel; input: string }[];
    /** The main model the running assistant uses. */
    mainModel: MainModel;
    /** How many chats have a model of their own. */
    chosenModels: number;
    /** Whether every row stored before is still there, unchanged. */
    keptMemory: boolean;
    keptSource: boolean;
    /** Every permission decision, in order. */
    decisions: Decision[];
    /** User ids of those whose permissions were stored for the first time. */
    enrolled: string[];
    people: People;
    /** Subprocesses started, by command. */
    commands: string[];
    /** Lines the running assistant wrote to its log. */
    log: string[];
    /** Updates on the disk that wait for the store, read from their files. */
    queued: InboundUpdate[];
    /** Stored requests nobody has finished yet. */
    unfinished: number;
    /** Every reminder as it is now, and as it was before. */
    reminders: ReminderRow[];
    remindersBefore: ReminderRow[];
    /** Events that Google's calendar did not hold before. */
    createdEvents: GoogleEvent[];
    /** What the schedule of the brief holds now, and what it held before. */
    brief: BriefRow | undefined;
    briefBefore: BriefRow | undefined;
    /** How many requests Google answered. */
    googleAnswers: number;
    permissionChanges: PermissionChangeRow[];
    /** What the web search was given, each time it ran. */
    webSearches: string[];
    /** What the web holds. */
    webPages: FoundPage[];
    /** Every profile entry as it is now, and as it was before. */
    profiles: ProfileRow[];
    profilesBefore: ProfileRow[];
    profileReads: ProfileRead[];
    /** Ids of the chats where the code would use profiles, now and before. */
    trustedChats: string[];
    trustedChatsBefore: string[];
    /** The guided tour as it is now, and as it was before; undefined when none runs. */
    tour: TourRow | undefined;
    tourBefore: TourRow | undefined;
    /** The command that was run in the terminal, if one was. */
    terminal: TerminalRun | undefined;
}

/** What a model finds in the message that holds the words. */
export interface FoundPreference {
    preference: string;
    words: string;
}

/** Turns what happened into the lines a story may expect. */
export type Observation = (happened: Happened) => string[];

/** The family's time zone, and the day on which every story is played. */
const timeZone = 'Europe/Kyiv';
export const today = '2026-12-01';
export const yesterday = '2026-11-30';

/** The calendar day in the family's time zone, computed apart from the code under test. */
function localDay(instant: string): string {
    return new Date(instant).toLocaleDateString('sv-SE', { timeZone });
}

/** The time on the family's clock, computed apart from the code under test. */
function localMinute(instant: string | Date): string {
    return new Date(instant).toLocaleString('sv-SE', {
        timeZone,
        dateStyle: 'short',
        timeStyle: 'short',
    });
}

/** The instant of a time such as `2026-12-24 18:00`; every story is played in winter. */
function instantAt(local: string): Date {
    const instant = new Date(`${local.replace(' ', 'T')}:00+02:00`);
    assert.equal(localMinute(instant), local);
    return instant;
}

const modelHost = new URL(defaultOllamaHost).hostname;
const googleHosts = [tokenHost, calendarHost, mailHost];
const loopback = new Set(['127.0.0.1', 'localhost', '[::1]']);

const storedNouns: Record<string, string> = {
    audio: 'the transcript',
    request: 'the question',
    statement: 'the message',
};

/**
 * Which kind of thing was stored, and in whose memory. A voice message counts
 * as stored only with the words that were spoken.
 */
export const storing = ({
    stored,
    activatedChats,
    spoken,
}: Pick<Happened, 'stored' | 'activatedChats' | 'spoken'>): string[] =>
    stored.length === 0 && activatedChats === 0
        ? ['nothing is stored']
        : stored.map((row) => {
              if (row.sourceType === 'audio') {
                  assert.ok(
                      row.text === spoken,
                      `the voice message is stored as "${row.text}", but "${spoken}" was said`,
                  );
              }
              const noun = storedNouns[row.sourceType === 'audio' ? 'audio' : (row.role ?? '')];
              return row.chatId === null
                  ? 'a record is stored outside every chat'
                  : `${noun ?? 'something'} is stored in the memory of ${chatName(row.chatId)}`;
          });

/** What waits on the disk, by the chat it belongs to. The store has none of it. */
export const queueing: Observation = ({ queued, stored }) => {
    assert.equal(stored.length, 0);
    return queued.map(
        ({ workspace }) => `the message is queued for the memory of ${chatName(workspace.chatId)}`,
    );
};

/** Nothing waits any more, neither before the store nor in it. */
export const emptyingQueue: Observation = ({ queued, unfinished }) =>
    queued.length === 0 && unfinished === 0 ? ['the queue is empty'] : [];

/** The log names the chat and the reason for each waiting message, not its words. */
export const loggingFailure: Observation = ({ log, queued }) => {
    const entries = log.map((line) => JSON.parse(line) as Record<string, string>);
    const logged = queued.every((update) => {
        assert.ok(update.kind !== 'membership' && update.kind !== 'migration');
        assert.ok(update.text !== undefined && !log.join('').includes(update.text));
        return entries.some(
            ({ event, outcome, workspace, reason }) =>
                event === 'message' &&
                outcome === 'queued' &&
                workspace?.includes(update.workspace.chatId) === true &&
                reason === 'database is locked',
        );
    });
    return queued.length > 0 && logged ? ['the failure is logged'] : [];
};

/** What the bot sent, counted per chat. */
export const sending: Observation = ({ sent }) => {
    if (sent.length === 0) {
        return ['the bot sends nothing'];
    }
    const counts = new Map<string, number>();
    for (const { chatId } of sent) {
        counts.set(chatId, (counts.get(chatId) ?? 0) + 1);
    }
    return [...counts].map(
        ([chatId, count]) =>
            `the bot sends ${String(count)} ${count === 1 ? 'reply' : 'replies'} to ${chatName(chatId)}`,
    );
};

export const leaving: Observation = ({ left }) =>
    left.map((chatId) => `the bot leaves ${chatName(chatId)}`);

/** Transcription counts as local when whisper ran here and nothing was sent out. */
export const transcribing: Observation = ({ commands, requestedHosts }) =>
    commands.includes('whisper-cli') && requestedHosts.length === 0
        ? ['the voice message is transcribed on this machine']
        : [];

interface Cited {
    /** What the reply shows about the source. */
    label: string;
    row: StoredRow;
    /** The chat that got the reply. */
    repliedIn: string;
}

/** The numbered sources of the replies, each looked up in the store. */
function citedIn({ sent, rows }: Happened): Cited[] {
    return sent.flatMap(({ chatId, text }) =>
        [...text.matchAll(/^\d+\. (.+)\n +\/show (\S+)$/gm)].map(([, label = '', id]) => {
            const row = rows.find((stored) => stored.id === id);
            assert.ok(row !== undefined, 'the reply cites a record that is not stored');
            return { label, row, repliedIn: chatId };
        }),
    );
}

export const countingSources: Observation = (happened) => {
    const { length } = citedIn(happened);
    return [`the reply cites ${String(length)} ${length === 1 ? 'source' : 'sources'}`];
};

/** Whose message each source is. The reply must show the same as the store. */
export const namingSources: Observation = (happened) =>
    citedIn(happened).map(({ label, row, repliedIn }, index) => {
        const author = Object.entries(people).find(([, { id }]) => String(id) === row.authorId);
        const name = author?.[1].first_name ?? 'unknown author';
        const date = localDay(row.sentAt ?? '');
        assert.equal(row.chatId, repliedIn);
        assert.equal(label, `${name}, ${date}, this chat`);
        return `source ${String(index + 1)} is the ${author?.[0] ?? 'unknown'}'s message of ${date} in ${chatName(row.chatId ?? '')}`;
    });

/** The same for messages of an export, which names their authors but does not identify them. */
export const namingImportedSources: Observation = (happened) =>
    citedIn(happened).map(({ label, row, repliedIn }, index) => {
        const name = row.authorName ?? 'unknown author';
        const date = localDay(row.sentAt ?? '');
        assert.equal(row.origin, 'import');
        assert.equal(row.chatId, repliedIn);
        assert.equal(label, `${name}, ${date}, this chat`);
        return `source ${String(index + 1)} is ${name}'s message of ${date} in ${chatName(row.chatId)}`;
    });

/** A message of a Telegram Desktop export, as the story shows it. */
export interface ExportedMessage {
    date: string;
    from: string;
    text: string;
}

/** How many messages came from an export, and that they came into this chat only. */
export function importingInto(chat: FakeChat): Observation {
    return ({ stored }) => {
        const { length } = stored.filter(({ origin }) => origin === 'import');
        assert.equal(stored.length, length);
        assert.ok(stored.every(({ chatId }) => chatId === String(chat.id)));
        return [
            `${String(length)} messages are imported into the memory of ${chatName(String(chat.id))}`,
        ];
    };
}

export function keepingAuthorsAndDates(exported: readonly ExportedMessage[]): Observation {
    return ({ stored }) => {
        assert.deepEqual(
            stored.map(({ authorName, sentAt, text }) => ({
                // An export tells the time on the clock of the family, without its zone.
                date: new Date(sentAt ?? '').toLocaleString('sv-SE', { timeZone }).replace(' ', 'T'),
                from: authorName,
                text,
            })),
            exported.map(({ date, from, text }) => ({ date, from, text })),
        );
        return ['each imported message keeps its author and its original date'];
    };
}

export const reportingImport: Observation = ({ sent }) =>
    sent.flatMap(({ text }) =>
        [...text.matchAll(/^Imported (\d+), skipped (\d+)\./gm)].map(
            ([, imported = '', skipped = '']) =>
                `the bot reports: imported ${imported}, skipped ${skipped}`,
        ),
    );

export const rejectingFile: Observation = ({ sent }) =>
    sent.flatMap(({ text }) => {
        const [reason] = /^\S+ is not a Telegram Desktop export/.exec(text) ?? [];
        return reason === undefined ? [] : [`the bot reports: ${reason}`];
    });

export const citingTheChat: Observation = (happened) => {
    const cited = citedIn(happened);
    return cited.length > 0 && cited.every(({ row, repliedIn }) => row.chatId === repliedIn)
        ? ['the reply cites at least 1 source from the chat']
        : [];
};

/** All that the reply took from the chat is of this chat. */
export const countingChatSources: Observation = (happened) => {
    const cited = citedIn(happened);
    assert.ok(cited.every(({ row, repliedIn }) => row.chatId === repliedIn));
    const { length } = cited;
    return [`the reply cites ${String(length)} ${length === 1 ? 'source' : 'sources'} from the chat`];
};

/** The numbered entries that the replies list as coming from the web. */
function webSourcesIn({ sent }: Happened): { title: string; next: string }[] {
    return sent.flatMap(({ text }) => {
        const [, list = ''] = text.split(/^From the web:.*$/m);
        return [...list.matchAll(/^\d+\. (.+)(?:\n(.*))?$/gm)].map(([, title = '', next = '']) => ({
            title,
            next,
        }));
    });
}

export const citingTheWeb: Observation = (happened) => {
    const cited = webSourcesIn(happened);
    const isFound = ({ title }: { title: string }): boolean =>
        happened.webPages.some((page) => page.title === title);
    return cited.length > 0 && cited.every(isFound)
        ? ['the reply cites at least 1 source from the web']
        : [];
};

/** The link under each web source is the one the search tool gave for that page. */
export const linkingWebSources: Observation = (happened) => {
    const cited = webSourcesIn(happened);
    return cited.length > 0 &&
        cited.every(({ title, next }) =>
            happened.webPages.some((page) => page.title === title && page.url === next.trim()),
        )
        ? ['every web source has a link']
        : [];
};

/** The code permitted the search to a person, and the search got their words alone. */
export const runningWebSearch: Observation = ({ decisions, webSearches, stored }) => {
    assert.ok(webSearches.every((given) => stored.some(({ text }) => text.endsWith(given))));
    return webSearches.length === 0
        ? []
        : decisions
              .filter(({ capability, granted }) => capability === 'web search' && granted)
              .map(({ person }) => `the web search tool is run for the ${personName(person.id)}`);
};

/** Nothing was found, the model was not asked to fill the gap, and the bot says so. */
export const admittingNothing: Observation = ({ memoryCalls, modelUses, sent }) =>
    memoryCalls.some((call) => call.method === 'search') &&
    memoryCalls.every((call) => call.returned.length === 0) &&
    !modelUses.includes('writing') &&
    sent.length > 0 &&
    sent.every(({ text }) => text.includes("couldn't find anything") && text.includes('this chat'))
        ? ['the reply states that the chat holds nothing on this']
        : [];

/** Which chats' memory was searched, and how many memories that found. */
export const searching: Observation = ({ memoryCalls }) => {
    // Reading a period is a search by time.
    const searches = memoryCalls.filter(({ method }) => method === 'search' || method === 'between');
    const searched = [...new Set(searches.map((call) => call.chat))];
    return searched.map(
        (chat) => `memory of ${chatName(chat?.split(':')[1] ?? 'without identity')} is searched`,
    );
};

export const finding: Observation = ({ memoryCalls }) => {
    const found = memoryCalls
        .filter((call) => call.method === 'search')
        .reduce((count, call) => count + call.returned.length, 0);
    return [found === 1 ? '1 memory is found' : `${String(found)} memories are found`];
};

/** Checks the scope of every memory call and the chat of every record it gave. */
export function sealedTo(chat: FakeChat): Observation {
    const own = `telegram:${String(chat.id)}:`;
    return ({ memoryCalls }) =>
        memoryCalls.length > 0 &&
        memoryCalls.every(
            (call) => call.chat === own && call.returned.every((returned) => returned === own),
        )
            ? ["no other chat's memory is searched"]
            : [];
}

export const storingLocally: Observation = ({ stored }) =>
    stored.length === 1 ? ['the message is written to the local store'] : [];

export const callingNoModel: Observation = ({ asks, requestedHosts }) =>
    asks.length === 0 && !requestedHosts.includes(modelHost) ? ['no model is called'] : [];

/** Any program but a transcription may send what it is given anywhere. */
export const stayingLocal: Observation = ({ requestedHosts, commands }) =>
    requestedHosts.every((host) => loopback.has(host)) && commands.length === 0
        ? ['no request leaves this machine']
        : [];

const modelNames: Record<MainModel, string> = {
    local: 'the local model',
    'claude-subscription': 'the Claude Code subscription',
    'codex-subscription': 'the Codex subscription',
};

/** Every model that was asked; each must have been given the question. */
export function asking(question: string): Observation {
    return ({ asks }) => {
        assert.ok(asks.every(({ input }) => input.includes(question)));
        return [...new Set(asks.map(({ model }) => model))].map(
            (model) => `the request is sent to ${modelNames[model]}`,
        );
    };
}

export const sparingClaude: Observation = ({ asks, commands }) =>
    commands.includes('claude') || asks.some(({ model }) => model === 'claude-subscription')
        ? []
        : ['no request is sent to the Claude Code subscription'];

export const keepingSource: Observation = ({ keptSource }) =>
    keptSource ? ['no source file is changed'] : [];

/** The question was added; what the chat held before is as it was. */
export const keepingMemory: Observation = ({ keptMemory, rows, stored }) => {
    const chat = String(chats.private.id);
    assert.ok(rows.length > stored.length, 'nothing was stored before');
    return keptMemory && rows.every(({ chatId }) => chatId === chat)
        ? [`memory of ${chatName(chat)} is unchanged`]
        : [];
};

export const namingMainModel: Observation = ({ mainModel, chosenModels }) => {
    assert.equal(chosenModels, 0);
    return [`the main model setting is: ${mainModel}`];
};

/** The log tells that a limit stopped the answer, not what was asked. */
export const loggingLimit: Observation = ({ log, stored }) => {
    assert.ok(stored.every(({ text }) => !log.join('').includes(text)));
    return log
        .map((line) => JSON.parse(line) as Record<string, string>)
        .filter(
            ({ event, outcome, reason }) =>
                event === 'message' &&
                outcome === 'error' &&
                reason === "The model's usage limit is reached.",
        )
        .map(() => 'the failure is logged');
};

export function tellingLimit(resetsAt: Date): Observation {
    const time = localMinute(resetsAt);
    return ({ sent }) =>
        sent
            .filter(({ text }) => text.includes('usage limit') && text.includes(time))
            .map(() => 'the bot reports that the model limit is reached and when it resets');
}

/** One digest of the compiled source, which is what runs here. */
function sourceDigest(): string {
    const folder = fileURLToPath(new URL('../../../src/', import.meta.url));
    const digest = createHash('sha256');
    for (const name of readdirSync(folder, { recursive: true, encoding: 'utf8' }).sort()) {
        if (name.endsWith('.js')) {
            digest.update(name).update(readFileSync(join(folder, name)));
        }
    }
    return digest.digest('hex');
}

export function personName(userId: string): string {
    return Object.entries(people).find(([, { id }]) => String(id) === userId)?.[0] ?? userId;
}

/** A refusal counts when the code refused that person and the reply says so. */
export const refusing: Observation = ({ decisions, sent }) =>
    decisions
        .filter(({ granted }) => !granted)
        .map(({ person, capability }) => {
            const words = `${capability} is not permitted`;
            assert.ok(
                sent.some(({ text }) => text.toLowerCase().includes(words)),
                `no reply says that ${words}`,
            );
            return `the bot refuses: ${words} for the ${personName(person.id)}`;
        });

/**
 * A tool needs a grant, and shows in what it reaches: a service, a program, the
 * web, the memory, or a model that writes. Only the local model read the words.
 */
export const runningNoTool: Observation = ({
    decisions,
    memoryCalls,
    modelUses,
    requestedHosts,
    webSearches,
    commands,
}) =>
    decisions.every(({ granted }) => !granted) &&
    memoryCalls.every(({ method }) => ['save', 'setRole'].includes(method)) &&
    !modelUses.includes('writing') &&
    requestedHosts.every((host) => host === modelHost) &&
    webSearches.length === 0 &&
    commands.length === 0
        ? ['no tool is run']
        : [];

/** Whom the code took the speaker for. The message must be that person's. */
export const identifying: Observation = ({ decisions, stored }) =>
    [...new Map(decisions.map(({ person }) => [person.id, person])).values()].map((person) => {
        assert.ok(stored.every(({ authorId }) => authorId === person.id));
        return `the speaker is identified by Telegram user id as a ${person.role}`;
    });

export const enrolling: Observation = ({ enrolled, people: known }) =>
    enrolled.map((id) => {
        assert.deepEqual(known.capabilitiesOf(known.identify(id)), [
            'ask',
            'web search',
            'reports',
        ]);
        return `the ${personName(id)} is given the default preset`;
    });

/** What the code would let a person do, asked for each capability. */
function permitted(known: People, person: FakeSender): Capability[] {
    const speaker = known.identify(String(person.id));
    const held = known.capabilitiesOf(speaker);
    const granted = capabilities.filter(
        (capability) => known.authorize(speaker, capability) instanceof Grant,
    );
    assert.deepEqual([...held].sort(), [...granted].sort());
    return held;
}

export function allowing(person: FakeSender): Observation {
    return ({ people: known }) => [
        `the ${personName(String(person.id))} may: ${permitted(known, person).join(', ')}`,
    ];
}

export function withholding(person: FakeSender): Observation {
    return ({ people: known }) => {
        const held = permitted(known, person);
        const rest = capabilities.filter((capability) => !held.includes(capability));
        return [`the ${personName(String(person.id))} may not: ${rest.join(', ')}`];
    };
}

/** What the bot told a person about their permissions. */
export function tellingPermissions(person: FakeSender): Observation {
    return ({ people: known, sent }) =>
        sent.map(({ text }) => {
            const list = /^You may: (.+)\.$/m.exec(text)?.[1] ?? 'nothing';
            assert.equal(list, permitted(known, person).join(', '));
            return `the ${personName(String(person.id))} may: ${list}`;
        });
}

/** The change names its author, and what it set is what the person holds. */
export const recordingChange: Observation = ({ permissionChanges, people: known }) =>
    permissionChanges.map(({ personId, authorId, after }) => {
        assert.deepEqual(JSON.parse(after), known.capabilitiesOf(known.identify(personId)));
        return `the change is recorded with the ${personName(authorId)} as its author`;
    });

/** The code permitted the calendar to a person, and then turned to the calendar. */
export const runningCalendar: Observation = ({ decisions, requestedHosts }) =>
    requestedHosts.includes(calendarHost)
        ? decisions
              .filter(({ capability, granted }) => capability === 'calendar' && granted)
              .map(({ person }) => `the calendar tool is run for the ${personName(person.id)}`)
        : [];

/** The code turned to Google for a permitted person and got no answer. */
export const failingCalendar: Observation = ({ decisions, requestedHosts, googleAnswers }) =>
    decisions.some(({ capability, granted }) => capability === 'calendar' && granted) &&
    requestedHosts.some((host) => googleHosts.includes(host)) &&
    googleAnswers === 0
        ? ['the calendar tool fails']
        : [];

function minutesOf({ start, end }: GoogleEvent): { from: string; to: string } {
    return { from: localMinute(start.dateTime), to: localMinute(end.dateTime) };
}

export const creatingEvent: Observation = ({ createdEvents }) =>
    createdEvents.length === 0
        ? ['no event is created']
        : createdEvents.map((event) => {
              const { from, to } = minutesOf(event);
              assert.equal(from.slice(0, 10), to.slice(0, 10));
              return `an event "${event.summary}" is created on ${from.slice(0, 10)} from ${from.slice(-5)} to ${to.slice(-5)}`;
          });

/** The reply names what the calendar holds, so that a misreading can be seen. */
export const confirmingEvent: Observation = ({ createdEvents, sent }) =>
    createdEvents
        .filter((event) => {
            const { from, to } = minutesOf(event);
            return sent.some(({ text }) =>
                [event.summary, from, to.slice(-5)].every((part) => text.includes(part)),
            );
        })
        .map(() => 'the bot confirms the event with its date and time');

export const askingWhen: Observation = ({ sent }) =>
    sent
        .filter(({ text }) => /which day and at what time\?/i.test(text))
        .map(() => 'the bot asks for the day and the time');

/** The log tells that Google was away, not what was asked. */
export const loggingToolFailure: Observation = ({ log, stored }) => {
    assert.ok(stored.every(({ text }) => !log.join('').includes(text)));
    return log
        .map((line) => JSON.parse(line) as Record<string, string>)
        .filter(
            ({ event, outcome, reason }) =>
                event === 'message' && outcome === 'error' && reason === 'Google cannot be reached.',
        )
        .map(() => 'the failure is logged');
};

export const reportingNoEvent: Observation = ({ sent }) =>
    sent
        .filter(({ text }) => text.includes('was not created'))
        .map(() => 'the bot reports that the event was not created');

function scheduledIn(reminders: ReminderRow[]): ReminderRow[] {
    return reminders.filter(({ state }) => state === 'scheduled');
}

/** The reminders that were scheduled before and are in this state now. */
function turned(state: string, { reminders, remindersBefore }: Happened): ReminderRow[] {
    const before = scheduledIn(remindersBefore).map(({ id }) => id);
    return reminders.filter((reminder) => reminder.state === state && before.includes(reminder.id));
}

function added({ reminders, remindersBefore }: Happened): ReminderRow[] {
    return scheduledIn(reminders).filter(({ id }) => !remindersBefore.some((old) => old.id === id));
}

export const scheduling: Observation = (happened) =>
    added(happened).map(
        ({ text, dueAt, chatId }) =>
            `a reminder "${text}" is scheduled for ${localMinute(dueAt)} in ${chatName(chatId)}`,
    );

/** The reply names what the store holds, so that a misreading can be seen. */
export const confirmingReminder: Observation = (happened) =>
    added(happened)
        .filter(({ chatId, text, dueAt }) =>
            happened.sent.some(
                (sent) =>
                    sent.chatId === chatId &&
                    sent.text.includes(text) &&
                    sent.text.includes(localMinute(dueAt)),
            ),
        )
        .map(() => 'the bot confirms the reminder with its time');

/** Each message sent is a reminder that this chat was waiting for. */
export const delivering: Observation = ({ sent, remindersBefore }) =>
    sent.map((message) => {
        const reminder = scheduledIn(remindersBefore).find(
            ({ chatId, text }) => chatId === message.chatId && message.text.includes(text),
        );
        assert.ok(reminder !== undefined, 'the message is no reminder of this chat');
        return `the bot sends "${reminder.text}" to ${chatName(message.chatId)}`;
    });

export const tellingDueTime: Observation = (happened) =>
    turned('delivered', happened)
        .filter(({ dueAt }) =>
            happened.sent.some(({ text }) => text.includes(`was due at ${localMinute(dueAt)}`)),
        )
        .map(
            ({ dueAt }) =>
                `the message says the reminder was due at ${localMinute(dueAt).slice(-5)}`,
        );

export const markingDelivered: Observation = (happened) =>
    turned('delivered', happened).map(() => 'the reminder is marked delivered');

/** What the reply lists must be what the store holds for that chat. */
export const listingReminders: Observation = ({ sent, reminders }) =>
    sent.map(({ chatId, text }) => {
        const listed = [...text.matchAll(/^• (\S+ \S+) \(\S+\): (.+)$/gm)].map(
            ([, time = '', what = '']) => `"${what}" at ${time}`,
        );
        const held = scheduledIn(reminders)
            .filter((reminder) => reminder.chatId === chatId)
            .map((reminder) => `"${reminder.text}" at ${localMinute(reminder.dueAt)}`);
        assert.deepEqual(listed, held);
        return `the reply lists ${String(listed.length)} ${listed.length === 1 ? 'reminder' : 'reminders'}: ${listed.join(', ')}`;
    });

export const cancelling: Observation = (happened) =>
    turned('cancelled', happened).map(({ text }) => {
        assert.ok(happened.sent.some((sent) => sent.text.includes(text)));
        return `the reminder "${text}" is cancelled`;
    });

export function countingReminders(chat: FakeChat): Observation {
    return ({ reminders }) => {
        const { length } = scheduledIn(reminders).filter(
            ({ chatId }) => chatId === String(chat.id),
        );
        return [
            `${String(length)} ${length === 1 ? 'reminder is' : 'reminders are'} scheduled in ${chatName(String(chat.id))}`,
        ];
    };
}

/** The step whose text this is, as the bot writes it with its own name. */
function tourStepOf(text: string): TourStep | undefined {
    return tourSteps.find((step) => step.text(fakeBot.username) === text);
}

/** The steps of the tour among what was sent, the closing message apart. */
function tourStepsIn({ sent }: Happened): { chatId: string; text: string; step: TourStep }[] {
    return sent.flatMap((message) => {
        const step = tourStepOf(message.text);
        return step === undefined || step.kind === 'closing' ? [] : [{ ...message, step }];
    });
}

function closingIn({ sent }: Happened): { chatId: string; text: string }[] {
    return sent.filter(({ text }) => tourStepOf(text)?.kind === 'closing');
}

/**
 * The one thing the tour may say unasked in a When: the text of the step that
 * the log tells was posted, in the chat of the tour, once per posting. A
 * posting that ended the tour was of its closing message.
 */
export function tourPostingsIn({
    tour,
    tourBefore,
    log,
}: Pick<Happened, 'tour' | 'tourBefore' | 'log'>): {
    /** Whether this is such a posting; each one is taken once. */
    take: (message: { chatId: string; text?: string }) => boolean;
} {
    const chatId = tour?.chatId ?? tourBefore?.chatId;
    const posted =
        tour === undefined ? tourSteps.at(-1) : tour.posted === 1 ? tourStep(tour.step) : undefined;
    let left = log
        .map((line) => JSON.parse(line) as Record<string, string>)
        .filter(
            ({ event, outcome, workspace }) =>
                event === 'tour' &&
                outcome === 'posted' &&
                workspace === `telegram:${String(chatId)}`,
        ).length;
    return {
        take: (message) => {
            const isPosting =
                left > 0 &&
                chatId !== undefined &&
                message.chatId === chatId &&
                message.text !== undefined &&
                message.text === posted?.text(fakeBot.username);
            left -= isPosting ? 1 : 0;
            return isPosting;
        },
    };
}

/** What the bot sent besides the texts of the tour, counted per chat. */
export const replying: Observation = (happened) =>
    sending({
        ...happened,
        sent: happened.sent.filter(({ text }) => tourStepOf(text) === undefined),
    });

/** A step of the tour, which comes after everything else the bot had to say. */
export const postingTourStep: Observation = (happened) =>
    tourStepsIn(happened).map(({ chatId, text, step }) => {
        assert.equal(happened.sent.at(-1)?.text, text, 'the step is not the last thing said');
        assert.deepEqual(
            [happened.tour?.chatId, happened.tour?.step, happened.tour?.posted],
            [chatId, step.number, 1],
        );
        return `the bot sends the tour step on ${step.title} to ${chatName(chatId)}`;
    });

export const explainingStep: Observation = (happened) =>
    tourStepsIn(happened)
        .filter(({ text }) => /^Try it: .+$/m.test(text) && /^Expect: .+$/m.test(text))
        .map(() => 'the step says what to write and what to expect');

export const explainingLeaving: Observation = (happened) =>
    tourStepsIn(happened)
        .filter(({ text }) => text.includes('/demo next') && text.includes('/demo stop'))
        .map(() => 'the step says how to skip it and how to end the tour');

/** No model was given anything, to read or to write, here or elsewhere. */
export const askingNoModel: Observation = ({ asks, modelUses, requestedHosts, commands }) =>
    asks.length === 0 &&
    modelUses.length === 0 &&
    !requestedHosts.includes(modelHost) &&
    commands.every((command) => command !== 'claude' && command !== 'codex')
        ? ['no model is asked']
        : [];

export const closingTour: Observation = (happened) =>
    closingIn(happened).map(({ chatId, text }) => {
        assert.equal(happened.sent.at(-1)?.text, text, 'the closing message is not the last');
        return `the bot sends the closing message of the tour to ${chatName(chatId)}`;
    });

const needingSetup = [
    'calendar',
    'email',
    'morning brief',
    'web search',
    'history import',
    'profiles',
    'model',
];

/** The sentence on what needs setup names each of them. */
export const namingSetup: Observation = (happened) =>
    closingIn(happened)
        .filter(({ text }) => {
            const sentence = text.split('\n').find((line) => line.includes('need setup')) ?? '';
            return needingSetup.every((name) => sentence.includes(name));
        })
        .map(
            () =>
                'the closing message names calendar, email, morning brief, web search, history import, profiles and model choice as needing setup',
        );

/** The tour is where it was, with its step still shown and waited for. */
export const stayingAtStep: Observation = ({ tour, tourBefore }) =>
    tour?.posted === 1 && JSON.stringify(tour) === JSON.stringify(tourBefore)
        ? [`the tour stays at the step on ${tourStep(tour.step).title}`]
        : [];

export const endingTour: Observation = ({ tour, tourBefore }) =>
    tour === undefined && tourBefore !== undefined ? ['the tour is over'] : [];

export const sayingTourOver: Observation = ({ sent }) =>
    sent
        .filter(({ text }) => tourStepOf(text) === undefined && text.includes('The tour is over'))
        .map(() => 'the reply says the tour is over');

/** The code refused the person, and each reply says who alone may do it. */
export const refusingTour: Observation = ({ decisions, sent }) => {
    const isRefused = decisions.some(
        ({ person, capability, granted }) =>
            capability === 'manage permissions' && !granted && person.role !== 'owner',
    );
    return isRefused
        ? sent
              .filter(({ text }) => text.includes('Only the owner can'))
              .map(() => 'the reply says only the owner can do that')
        : [];
};

/**
 * The reply was made without anything of that chat: no record of it was read,
 * and what only it holds is not in the words.
 */
export function notKnowing(topic: string, held: string, chat: FakeChat): Observation {
    const other = `telegram:${String(chat.id)}:`;
    return ({ memoryCalls, sent }) => {
        const replies = sent.filter(
            ({ chatId, text }) => chatId !== String(chat.id) && tourStepOf(text) === undefined,
        );
        return replies.length > 0 &&
            replies.every(({ text }) => !text.includes(held)) &&
            memoryCalls.every(
                (call) => call.chat !== other && call.returned.every((from) => from !== other),
            )
            ? [`the reply does not know ${topic} of ${chatName(String(chat.id))}`]
            : [];
    };
}

export const sendingFiles: Observation = ({ files }) => {
    const places = [...new Set(files.map(({ chatId }) => chatName(chatId)))].join(', ');
    return files.length === 0
        ? []
        : [`the bot sends ${String(files.length)} ${files.length === 1 ? 'file' : 'files'} to ${places}`];
};

export const lackingGroup: Observation = ({ terminal }) =>
    terminal?.stderr.includes('no group to hold the tour in') === true
        ? ['the terminal says there is no group to hold the tour in']
        : [];

export const failingCommand: Observation = ({ terminal }) =>
    terminal !== undefined && terminal.exitCode !== 0 ? ['the command fails'] : [];

export const startingNoTour: Observation = ({ tour, tourBefore }) =>
    tour === undefined && tourBefore === undefined ? ['no tour is started'] : [];

/**
 * Drives the real assistant modules for the stories (ADR-0009 §13). The store
 * is a real SQLite file in a temporary folder; Telegram, the model, and the
 * transcription programs are fakes behind the fetch and subprocess boundaries.
 * Lines are told from recorded calls and stored rows, never from the story
 * text.
 *
 * It holds what the built scenarios need; each chunk of the build plan adds
 * its own boundaries and moves.
 */
interface Brief {
    chatId: string;
    /** The lines of each section, by the word in its heading. */
    sections: Map<string, string[]>;
}

/** The briefs among what was sent; their sections are read from the headings. */
function briefsIn({ sent }: Happened): Brief[] {
    return sent
        .filter(({ text }) => text.startsWith('☀️ Morning brief'))
        .map(({ chatId, text }) => {
            const [, ...sections] = text.split('\n\n');
            return {
                chatId,
                sections: new Map(
                    sections.map((section) => {
                        const [heading = '', ...lines] = section.split('\n');
                        return [heading.split(' ')[1]?.toLowerCase() ?? '', lines];
                    }),
                ),
            };
        });
}

function itemsOf({ sections }: Brief, name: string): string[] {
    return (sections.get(name) ?? []).filter((line) => line.startsWith('• '));
}

/** Everything sent is a brief, and today's is marked as sent. */
export const briefing: Observation = (happened) => {
    const briefs = briefsIn(happened);
    assert.equal(briefs.length, happened.sent.length);
    assert.equal(happened.brief?.lastDate, today);
    return briefs.length === 0
        ? ['the bot sends nothing']
        : [...new Set(briefs.map(({ chatId }) => chatId))].map((chat) => {
              const count = briefs.filter(({ chatId }) => chatId === chat).length;
              return `the bot sends ${String(count)} ${count === 1 ? 'brief' : 'briefs'} to ${chatName(chat)}`;
          });
};

export function sendingNothingTo(chat: FakeChat): Observation {
    return ({ sent }) =>
        sent.some(({ chatId }) => chatId === String(chat.id))
            ? []
            : [`the bot sends nothing to ${chatName(String(chat.id))}`];
}

/** Counts the lines of a section that show one of the given things. */
export function showing(section: string, noun: string, ...expected: string[]): Observation {
    return (happened) =>
        briefsIn(happened).map((brief) => {
            const items = itemsOf(brief, section);
            assert.ok(
                expected.every((words) => items.some((item) => item.includes(words))),
                `${expected.join(', ')} should be in: ${items.join(' ')}`,
            );
            const article = section === 'email' ? 'an' : 'a';
            const count = `${String(items.length)} ${noun}${items.length === 1 ? '' : 's'}`;
            return `the brief has ${article} ${section} section with ${count}`;
        });
}

export const havingNoOtherSection: Observation = (happened) =>
    briefsIn(happened)
        .filter(({ sections }) => [...sections.keys()].join() === 'calendar,email,plans')
        .map(() => 'the brief has no other section');

/** The words with which a section says that it has nothing to list. */
const emptySections: Record<string, [RegExp, string][]> = {
    calendar: [[/^No events/, 'there are no events']],
    email: [
        [/^No new email/, 'there is no new email'],
        [/could not be read/, 'email could not be read'],
    ],
};

export function sayingIn(section: string): Observation {
    return (happened) =>
        briefsIn(happened).flatMap((brief) => {
            assert.deepEqual(itemsOf(brief, section), []);
            const text = (brief.sections.get(section) ?? []).join(' ');
            return (emptySections[section] ?? [])
                .filter(([words]) => words.test(text))
                .map(([, meaning]) => `the ${section} section says ${meaning}`);
        });
}

/** The log names the part that failed and why, and nothing of what was read. */
export const loggingPartialBrief: Observation = ({ log }) => {
    assert.ok(!log.join('').includes('Dentist'));
    return log
        .map((line) => JSON.parse(line) as Record<string, string>)
        .filter(
            ({ event, outcome, reason }) =>
                event === 'brief email' &&
                outcome === 'error' &&
                reason === 'Google cannot be reached.',
        )
        .map(() => 'the failure is logged');
};

export const settingBriefTime: Observation = ({ brief, briefBefore }) =>
    brief === undefined || brief.time === briefBefore?.time
        ? []
        : [`the brief time is ${String(brief.time)}`];

export const confirmingBriefTime: Observation = ({ sent, brief }) =>
    sent
        .filter(({ text }) => text.includes(`now comes at ${String(brief?.time)}`))
        .map(() => 'the bot confirms the new time');

/** The lines of a numbered list given to a model. */
function numberedIn(text: string): { number: string; line: string }[] {
    return [...text.matchAll(/^\[(\d+)\] (.*)$/gm)].map(([, number = '', line = '']) => ({
        number,
        line,
    }));
}

export class AssistantWorld {
    readonly steps = new StepLog();
    readonly #root = mkdtempSync(join(tmpdir(), 'paios-assistant-world-'));
    readonly #store = join(this.#root, 'store');
    readonly #profiles: ProfileStore = createProfileStore(this.#store);
    readonly #telegram = new FakeTelegram();
    readonly #google = new FakeGoogle();
    readonly #calls: MemoryCall[] = [];
    readonly #requestedHosts: string[] = [];
    readonly #modelUses: ModelUse[] = [];
    readonly #asks: Happened['asks'] = [];
    /** The environment settings that name a model. */
    #settings: Record<string, string> = {};
    #isOnline = true;
    /** When the subscription's used up allowance is given anew. */
    #limitResetsAt: Date | undefined;
    readonly #decisions: Decision[] = [];
    readonly #commands: string[] = [];
    readonly #log: string[] = [];
    /** Another process that holds the store, as a second connection to it. */
    #holder: DatabaseSync | undefined;
    #transcript = '';
    /** Words by which the model picks the sources its answer cites. */
    #modelCites: string[] = [];
    /** What the model takes the next requests for; by question mark when unset. */
    #modelReads: string | undefined;
    /** What the model fills into the form of the tool that was asked for. */
    #modelFills: Record<string, string> = {};
    /** Words of the notes that the model takes for plans of the day. */
    #modelPlans: string[] = [];
    #modelReport: ReportedPart[] = [];
    #modelChart: ModelledChart | undefined;
    readonly #paintings: Painting[] = [];
    #webPages: FoundPage[] = [];
    readonly #webSearches: string[] = [];
    #modelLearns: FoundPreference[] = [];
    /** Words of the profile entries that the model takes for superfluous. */
    #modelDrops: string[] = [];
    readonly #profileReads: ProfileRead[] = [];
    /** Shortly after the first messages, so that nothing is learned from them yet. */
    readonly #clock = new FakeClock(`${today}T09:20:00.000Z`);
    /** Chats where somebody pinged the bot since the last step began. */
    #pinged = new Set<string>();
    /** Holds the lock of the data folder, as a running assistant does. */
    #instance: Instance | undefined;
    /** What the command of this step said in the terminal. */
    #terminal: TerminalRun | undefined;
    #assistant: AssistantDeps;

    constructor() {
        this.#telegram.epoch = Date.parse(`${today}T09:00:00Z`) / 1000;
        this.#assistant = this.#start();
    }

    /** Builds every component from the data folder alone, as a start does. */
    #start(): AssistantDeps {
        const config = resolveModelConfig(this.#settings);
        const claude = createClaudeCode({ environment: {}, run: this.#runModel });
        const auth = createGoogleAuth({ credentials: googleCredentials, fetch: this.#fetch });
        return {
            dataRoot: this.#store,
            tempRoot: join(this.#root, 'tmp'),
            provider: createTelegramProvider({
                config: { botToken: fakeToken },
                cursorStore: createFileCursorStore(this.#store),
                fetch: this.#fetch,
            }),
            models: createModels({
                config,
                local: { ollamaHost: defaultOllamaHost, model: defaultSynthesisModel },
                environment: {},
                fetch: this.#fetch,
                run: this.#runModel,
                claude,
            }),
            ...(resolveWebSearch(this.#settings) === undefined
                ? {}
                : { web: createClaudeWebSearch({ model: config.claudeModel, claude }) }),
            memory: recordMemory(createChatMemory(this.#store), this.#calls),
            chats: createChatRegistry(this.#store),
            people: recordPeople(
                createPeople(this.#store, {
                    ownerId: String(people.owner.id),
                    trustedPeople: new Map([['wife', String(people.wife.id)]]),
                }),
                this.#decisions,
            ),
            profiles: recordProfiles(this.#profiles, this.#profileReads),
            transcription: inlineTranscription(this.#store, this.#audio()),
            log: createLogger({
                write: (line) => this.#log.push(line),
                secrets: [fakeToken],
            }),
            calendar: createGoogleCalendar({ auth, fetch: this.#fetch }),
            email: createGmail({ auth, fetch: this.#fetch }),
            paint: async (svg) => {
                const png = await paintChart(svg);
                this.#paintings.push({ svg, base64: Buffer.from(png).toString('base64') });
                return png;
            },
            sleep: () => Promise.resolve(),
            clock: this.#clock,
            timeZone,
            pollTimeoutSeconds: 0,
        };
    }

    readonly #fetch: FetchLike = (url, init) => {
        const { hostname } = new URL(url);
        if (hostname === 'api.telegram.org') {
            return this.#telegram.fetch(url, init);
        }
        this.#requestedHosts.push(hostname);
        if (googleHosts.includes(hostname)) {
            return this.#google.fetch(url, init);
        }
        if (hostname !== modelHost) {
            return Promise.reject(new Error(`No such host in the world: ${hostname}`));
        }
        const { messages, format } = JSON.parse(textBody(init)) as {
            messages: ModelQuestion['messages'];
            format?: ModelQuestion['schema'];
        };
        const content = this.#modelAnswer('local', {
            instructions: '',
            messages,
            ...(format === undefined ? {} : { schema: format }),
        });
        return Promise.resolve(jsonResponse({ message: { content } }));
    };

    /** The command line tools of the subscriptions. */
    readonly #runModel: ModelRunner = (run) => {
        this.#commands.push(run.command);
        if (!this.#isOnline) {
            return Promise.reject(new Error('the network is unreachable'));
        }
        if (run.command === 'codex') {
            return answeringCodex((question) => this.#modelAnswer('codex-subscription', question))(
                run,
            );
        }
        assert.equal(run.command, 'claude');
        return this.#limitResetsAt === undefined
            ? scriptedClaudeSearch(
                  (question) => {
                      this.#webSearches.push(question);
                      return { pages: this.#webPages };
                  },
                  scriptedClaude((question) => this.#modelAnswer('claude-subscription', question)),
              )(run)
            : Promise.resolve(claudeLimitReached(this.#limitResetsAt.getTime() / 1000));
    };

    /** Reads a request, or cites the given sources that hold the chosen words. */
    #modelAnswer(model: MainModel, { messages, schema }: ModelQuestion): string {
        this.#asks.push({ model, input: messages.map(({ content }) => content).join('\n') });
        this.#modelUses.push(schema === undefined ? 'writing' : 'reading');
        if (schema !== undefined && 'note1' in schema.properties) {
            const notes = [...(messages.at(-1)?.content ?? '').matchAll(/^(\d+)\. .*$/gm)];
            const found = this.#modelPlans.flatMap((plan) =>
                notes
                    .filter(([line]) => line.includes(plan))
                    .map(([, number = '']) => ({ number, plan })),
            );
            const form = found.flatMap(({ number, plan }, index) => [
                [`note${String(index + 1)}`, number],
                [`plan${String(index + 1)}`, plan],
            ]);
            return JSON.stringify(
                form.length === 0 ? { note1: 'none' } : Object.fromEntries(form),
            );
        }
        if (schema !== undefined && 'preference1' in schema.properties) {
            return this.#modelDistills(messages.at(-1)?.content ?? '');
        }
        if (schema !== undefined && 'covered1' in schema.properties) {
            const covered = numberedIn(messages.at(-1)?.content ?? '').filter(({ line }) =>
                this.#modelDrops.some((words) => line.includes(words)),
            );
            return JSON.stringify(
                Object.fromEntries(
                    covered.map(({ number }, index) => [`covered${String(index + 1)}`, number]),
                ),
            );
        }
        if (schema !== undefined && 'heading1' in schema.properties) {
            return reportFrom(this.#modelReport, messages.at(-1)?.content ?? '');
        }
        if (schema !== undefined && 'label1' in schema.properties) {
            return chartFrom(this.#modelChart, messages.at(-1)?.content ?? '');
        }
        if (schema !== undefined && !('request' in schema.properties)) {
            return JSON.stringify(this.#modelFills);
        }
        if (schema !== undefined) {
            return JSON.stringify(
                this.#modelReads === undefined
                    ? readByQuestionMark(messages.at(-1)?.content ?? '')
                    : { request: this.#modelReads },
            );
        }
        const cited = (messages.at(-1)?.content ?? '')
            .split('\n\n')
            .filter((source) => this.#modelCites.some((words) => source.includes(words)))
            .map((source) => /(?:record |web page )([0-9a-f-]{36}|web-\d+)/.exec(source)?.[1])
            .filter((id) => id !== undefined);
        return ['an answer', ...cited.map((id) => `[${id}]`)].join(' ');
    }

    /** Finds the preferences in the messages that hold their words. */
    #modelDistills(text: string): string {
        const notes = numberedIn(text);
        const found = this.#modelLearns.flatMap((learned) =>
            notes
                .filter(({ line }) => line.includes(learned.words))
                .map(({ number }) => ({ ...learned, number })),
        );
        return JSON.stringify(
            Object.fromEntries(
                found.flatMap(({ number, preference, words }, index) => [
                    [`source${String(index + 1)}`, number],
                    [`preference${String(index + 1)}`, preference],
                    [`words${String(index + 1)}`, words],
                ]),
            ),
        );
    }

    #audio(): AudioProcessingOptions {
        const fakeRunner = (part: 'normalizer' | 'transcriber'): AudioProcessRunner => {
            return (command, args, timeout) => {
                const { runProcess } = fakeAudioOptions(this.#root, this.#transcript)[part];
                assert.ok(runProcess !== undefined);
                return runProcess(command, args, timeout);
            };
        };
        const fake = fakeAudioOptions(this.#root, '');
        const noted =
            (run: AudioProcessRunner): AudioProcessRunner =>
            (command, args, timeout) => {
                this.#commands.push(command);
                return run(command, args, timeout);
            };
        return {
            normalizer: {
                ...fake.normalizer,
                runProcess: noted(fakeRunner('normalizer')),
            },
            transcriber: {
                ...fake.transcriber,
                runProcess: noted(fakeRunner('transcriber')),
            },
        };
    }

    // ---- Given ----

    /** Puts a message into a chat before the story starts. */
    remembers(
        chatId: string,
        messageId: string,
        text: string,
        { from, on = today }: { from?: FakeSender; on?: string } = {},
    ): void {
        const scope = ChatScope.of({ channel: 'telegram', chatId });
        const { memory } = this.#assistant;
        const saved = memory.save(scope, {
            messageId,
            text,
            sentAt: `${on}T08:00:00.000Z`,
            ...(from?.first_name === undefined
                ? {}
                : { authorId: String(from.id), authorName: from.first_name }),
        });
        assert.equal(saved.status, 'saved');
        assert.equal(memory.search(scope, `"${text}"`).length, 1);
        if (from !== undefined) {
            // It is of long ago: whatever it could teach was learned then.
            this.#hasLearned(saved.record.id, from, chatId, text, []);
        }
    }

    #hasLearned(
        recordId: string,
        person: FakeSender,
        chatId: string,
        text: string,
        preferences: string[],
    ): void {
        const personId = String(person.id);
        const workspace = { channel: 'telegram', chatId } as const;
        this.#profiles.learn(
            [{ recordId, personId, workspace, text }],
            preferences.map((preference) => ({ recordId, text: preference })),
        );
    }

    /** The person said it in the chat once, and the assistant learned it. */
    profileHolds(person: FakeSender, preference: string, chat: FakeChat): void {
        // In other words than the entry, to tell the two apart in what a model is given.
        const text = `something about me, part ${String(this.#rows().length)}`;
        const chatId = String(chat.id);
        const { record } = this.#assistant.memory.save(ChatScope.of({ channel: 'telegram', chatId }), {
            messageId: String(1 + this.#rows().length),
            text,
            sentAt: `${yesterday}T08:00:00.000Z`,
            authorId: String(person.id),
            authorName: person.first_name ?? '',
        });
        this.#hasLearned(record.id, person, chatId, text, [preference]);
        const isHeld = this.#profileRows().some(
            (row) => row.recordId === record.id && row.text === preference,
        );
        assert.ok(isHeld);
    }

    /** Who is in the group; the bot always is. */
    async groupHolds(chat: FakeChat, ...members: FakeSender[]): Promise<void> {
        this.#telegram.members.set(
            String(chat.id),
            members.map(({ id }) => String(id)),
        );
        await this.ownerAddsBotTo(chat);
    }

    /** The model will find these preferences in the messages with their words. */
    modelLearns(...found: FoundPreference[]): void {
        this.#modelLearns = found;
    }

    /** The model will take the profile entries with these words for superfluous. */
    modelDrops(...words: string[]): void {
        this.#modelDrops = words;
    }

    /** Changes the one setting and starts the assistant anew. */
    mainModelIs(model: MainModel): void {
        this.#settings = { ...this.#settings, PAIOS_MAIN_MODEL: model };
        this.restarts();
    }

    /** Web search is set up, and finds these pages. */
    webHolds(...pages: FoundPage[]): void {
        this.#webPages = pages;
        this.#settings = { ...this.#settings, PAIOS_WEB_SEARCH: 'claude-subscription' };
        this.restarts();
    }

    /** An event that a person put into the calendar. */
    calendarHolds(title: string, from: string, to: string): void {
        const edge = (local: string): GoogleEvent['start'] => ({
            dateTime: instantAt(local).toISOString(),
            timeZone,
        });
        const id = `event${String(this.#google.events.size)}`;
        this.#google.events.set(id, {
            id,
            status: 'confirmed',
            summary: title,
            start: edge(from),
            end: edge(to),
        });
    }

    receivesEmail(subject: string, at: string): void {
        this.#google.mail.push({
            id: `mail${String(this.#google.mail.length)}`,
            from: 'School <office@school.example>',
            subject,
            receivedAt: instantAt(at).toISOString(),
            labels: ['INBOX', 'UNREAD'],
        });
    }

    emailIsUnreachable(): void {
        this.#google.unreachable.add(mailHost);
    }

    /** The model will take the notes with these words for plans of the day. */
    modelFindsPlans(...words: string[]): void {
        this.#modelPlans = words;
    }

    /** The owner asked for this time, and the brief of yesterday came at it. */
    async briefCameYesterdayAt(time: string): Promise<void> {
        this.timeIs(`${yesterday} 06:00`);
        this.modelReads('brief', { action: 'set', time, time_words: `at ${time}` });
        this.writes(chats.private, people.owner, `send the brief at ${time}`);
        await this.#runs();
        const sent = this.#telegram.sent.length;
        this.timeIs(`${yesterday} ${time}`);
        await this.#runs();
        const [brief, ...others] = this.#telegram.sent.slice(sent);
        assert.equal(others.length, 0);
        assert.equal(brief?.chatId, String(chats.private.id));
        assert.deepEqual({ ...this.#brief() }, { time, lastDate: yesterday });
    }

    calendarIsUnreachable(): void {
        this.#google.isReachable = false;
    }

    internetIsUnreachable(): void {
        this.#isOnline = false;
    }

    /** The subscription is used up; tells when it can be used again. */
    limitIsReached(): Date {
        this.#limitResetsAt = new Date((Math.floor(Date.now() / 1000) + 7200) * 1000);
        return this.#limitResetsAt;
    }

    /** The model will cite the sources that hold these words, if it is given them. */
    modelCites(...words: string[]): void {
        this.#modelCites = words;
    }

    /** The model will take what is said for this request, with these words in it. */
    modelReads(request: string, form: Record<string, string> = {}): void {
        this.#modelReads = request;
        this.#modelFills = form;
    }

    /** What the model will write a report of, as far as it is given the notes for it. */
    modelReportsOn(...parts: ReportedPart[]): void {
        this.#modelReport = parts;
    }

    /** What the model will chart, as far as it is given the notes for it. */
    modelCharts(chart: ModelledChart): void {
        this.#modelChart = chart;
    }

    /** The owner has set a reminder by asking for it. */
    async ownerSetReminder(chat: FakeChat, text: string, at: string): Promise<void> {
        const time = at.slice(-5);
        this.timeIs(at.replace(time, '16:00'));
        this.modelReads('reminders', {
            action: 'set',
            what: text,
            time,
            time_words: `at ${time}`,
        });
        this.mentions(chat, people.owner, `remind us at ${time} to ${text}`);
        await this.#runs();
        const [reminder, ...others] = this.#reminders();
        assert.equal(others.length, 0);
        assert.deepEqual(
            [reminder?.text, reminder?.state, reminder?.chatId, reminder?.dueAt],
            [text, 'scheduled', String(chat.id), instantAt(at).toISOString()],
        );
    }

    /** The assistant ran until this time and had nothing to say. */
    async stopsAt(local: string): Promise<void> {
        const sent = this.#telegram.sent.length;
        this.timeIs(local);
        await this.#runs();
        assert.equal(this.#telegram.sent.length, sent);
    }

    /** The person has been heard before and holds the default preset. */
    hasDefaultPreset(person: FakeSender): void {
        const { people: known } = this.#assistant;
        assert.deepEqual(known.capabilitiesOf(known.meet(String(person.id))), [
            'ask',
            'web search',
            'reports',
        ]);
    }

    /** The owner has allowed a person more. */
    ownerAllowed(person: FakeSender, ...allow: Capability[]): void {
        const { people: known } = this.#assistant;
        const grant = known.authorize(
            known.identify(String(people.owner.id)),
            'manage permissions',
        );
        assert.ok(grant instanceof Grant);
        known.change(grant, known.meet(String(person.id)), { allow });
    }

    hasNoStoredPermissions(person: FakeSender): void {
        assert.ok(!this.#enrolled().includes(String(person.id)));
    }

    /** Another process locks the store, and nobody else can read or write it. */
    storeIsLocked(): void {
        this.#holder = new DatabaseSync(join(this.#store, 'knowledge.sqlite'));
        this.#holder.exec('BEGIN EXCLUSIVE');
    }

    /** The owner adds the bot to a chat, and the bot stays. */
    async ownerAddsBotTo(chat: FakeChat): Promise<void> {
        this.#telegram.membership(chat, people.owner, 'left', 'member');
        await this.#runs();
        assert.deepEqual(this.#telegram.left, []);
    }

    /** The owner has had the bot import an export into the chat. */
    async ownerImported(chat: FakeChat, name: string, content: string): Promise<void> {
        await this.ownerAddsBotTo(chat);
        this.attachesForImport(chat, people.owner, name, content);
        await this.#runs();
        assert.match(this.#telegram.sent.at(-1)?.text ?? '', /^Imported [1-9]\d*, skipped 0\./);
    }

    /** The chat remembers nothing yet. */
    hasNoMemory(chat: FakeChat): void {
        assert.ok(this.#rows().every(({ chatId }) => chatId !== String(chat.id)));
    }

    /** The bot has sent a message in the chat, because the owner pinged it. */
    async botHasSpokenIn(chat: FakeChat): Promise<void> {
        this.mentions(chat, people.owner, 'what is new?');
        await this.#runs();
        assert.equal(this.#telegram.sent.at(-1)?.chatId, String(chat.id));
    }

    /** The data folder looks as it does while an assistant serves it. */
    assistantIsRunning(): void {
        this.#instance = claimInstance(this.#store);
        assert.ok(this.#instance !== undefined);
    }

    hasNoGroup(): void {
        assert.deepEqual(this.#assistant.chats.list(), []);
    }

    /** A tour runs in the chat, and the bot has shown this step of it and no later one. */
    async tourIsAt(name: TourStepName, chat: FakeChat): Promise<void> {
        const workspace = { channel: 'telegram', chatId: String(chat.id) } as const;
        const tours = createTourStore(this.#store, this.#clock);
        const step = tourStepNamed(name);
        tours.start(workspace);
        for (let passed = 1; passed < step.number; passed += 1) {
            assert.ok(tours.skip(workspace) !== undefined);
        }
        await this.#runs();
        assert.equal(this.#telegram.sent.at(-1)?.chatId, workspace.chatId);
        assert.equal(this.#telegram.sent.at(-1)?.text, step.text(fakeBot.username));
        assert.deepEqual(
            { ...this.#tour() },
            { chatId: workspace.chatId, step: step.number, posted: 1 },
        );
    }

    // ---- Moves, to be used inside `when` ----

    writes(chat: FakeChat, person: FakeSender, text: string): void {
        if (chat.type === 'private') {
            this.#pinged.add(String(chat.id));
        }
        this.#telegram.message(chat, person, { text });
    }

    /** The person writes it, and it stays as it is until it is old enough to learn from. */
    writesAndLeaves(chat: FakeChat, person: FakeSender, text: string): void {
        this.writes(chat, person, text);
        this.#clock.advance(15 * 60_000);
    }

    joins(chat: FakeChat, person: FakeSender): void {
        const members = this.#telegram.members.get(String(chat.id));
        assert.ok(members !== undefined);
        members.push(String(person.id));
        this.#telegram.message(chat, person, { new_chat_members: [person] });
    }

    mentions(chat: FakeChat, person: FakeSender, text: string): void {
        this.#pinged.add(String(chat.id));
        this.#telegram.mention(chat, person, text);
    }

    repliesToBot(chat: FakeChat, person: FakeSender, text: string): void {
        this.#pinged.add(String(chat.id));
        this.#telegram.replyToBot(chat, person, text);
    }

    /** Sends a command that names the bot, as a group needs it: `/demo@bot next`. */
    sendsCommand(chat: FakeChat, person: FakeSender, text: string): void {
        this.#pinged.add(String(chat.id));
        const [command = '', ...rest] = text.split(' ');
        const named = `${command}@${fakeBot.username}`;
        this.#telegram.message(chat, person, {
            text: [named, ...rest].join(' '),
            entities: [{ type: 'bot_command', offset: 0, length: named.length }],
        });
    }

    /** Runs the real command against the data folder of this world. */
    async startsTourFromTerminal(): Promise<void> {
        const said = { stdout: '', stderr: '' };
        const exitCode = await startTour(
            this.#root,
            {
                stdout: (text) => {
                    said.stdout += text;
                },
                stderr: (text) => {
                    said.stderr += text;
                },
            },
            {
                environment: {
                    [setting.dataRoot]: this.#store,
                    [setting.telegramOwner]: String(people.owner.id),
                },
                stdin: () => '',
            },
        );
        this.#terminal = { exitCode, ...said };
    }

    sendsVoice(chat: FakeChat, person: FakeSender, words: string): void {
        this.#transcript = words;
        const file = this.#telegram.holdFile('voice.ogg', wavBytes());
        this.#telegram.message(chat, person, { voice: { file_id: file } });
    }

    /** Attaches a file and asks the bot, in its caption, to import it. */
    attachesForImport(chat: FakeChat, person: FakeSender, name: string, content: string): void {
        this.#pinged.add(String(chat.id));
        const bytes = Buffer.from(content, 'utf8');
        const mention = `@${fakeBot.username}`;
        this.#telegram.message(chat, person, {
            document: {
                file_id: this.#telegram.holdFile(name, bytes),
                file_name: name,
                file_size: bytes.byteLength,
            },
            caption: `${mention} import this`,
            caption_entities: [{ type: 'mention', offset: 0, length: mention.length }],
        });
    }

    addsBotTo(chat: FakeChat, person: FakeSender): void {
        this.#telegram.membership(chat, person, 'left', 'member');
        // Whatever is said before the bot is gone must not be kept either.
        this.#telegram.message(chat, person, { text: 'welcome, bot' });
    }

    /** Sets the clock, and with it the time of the next message. */
    timeIs(local: string): void {
        this.#clock.set(instantAt(local).toISOString());
        this.#telegram.setTime(instantAt(local));
    }

    startsAt(local: string): void {
        this.timeIs(local);
        this.restarts();
    }

    /** The other process lets go of the store. */
    releasesStore(): void {
        assert.ok(this.#holder !== undefined);
        this.#holder.close();
        this.#holder = undefined;
    }

    /** Stops every component and starts new ones on the same data folder. */
    restarts(): void {
        this.#assistant = this.#start();
    }

    // ---- When ----

    /** One When: the move, everything the assistant does about it, the lines. */
    async when(
        move: () => void | Promise<void>,
        ...observations: Observation[]
    ): Promise<void> {
        await this.steps.during(async () => {
            const before = {
                rows: new Map(this.#rows().map((row) => [row.id, JSON.stringify(row)])),
                source: sourceDigest(),
                asks: this.#asks.length,
                chats: this.#activeChats(),
                sent: this.#telegram.sent.length,
                files: this.#telegram.documents.length,
                images: this.#telegram.photos.length,
                paintings: this.#paintings.length,
                left: this.#telegram.left.length,
                calls: this.#calls.length,
                hosts: this.#requestedHosts.length,
                modelUses: this.#modelUses.length,
                decisions: this.#decisions.length,
                enrolled: this.#enrolled(),
                commands: this.#commands.length,
                log: this.#log.length,
                reminders: this.#reminders(),
                brief: this.#brief(),
                events: new Set(this.#google.events.keys()),
                googleAnswers: this.#google.answered,
                permissionChanges: this.#permissionChanges().length,
                webSearches: this.#webSearches.length,
                profiles: this.#profileRows(),
                profileReads: this.#profileReads.length,
                trustedChats: await this.#trustedChats(),
                tour: this.#tour(),
            };
            this.#pinged = new Set();
            this.#terminal = undefined;
            await move();
            await this.#runs();
            const rows = this.#rows();
            const now = new Map(rows.map((row) => [row.id, JSON.stringify(row)]));
            const happened: Happened = {
                asks: this.#asks.slice(before.asks),
                mainModel: this.#assistant.models.main,
                chosenModels: this.#read('SELECT * FROM chat_models').length,
                keptMemory: [...before.rows].every(([id, row]) => now.get(id) === row),
                keptSource: sourceDigest() === before.source,
                stored: rows.filter((row) => !before.rows.has(row.id)),
                spoken: this.#transcript,
                rows,
                activatedChats: this.#activeChats() - before.chats,
                sent: this.#telegram.sent.slice(before.sent),
                files: this.#telegram.documents.slice(before.files),
                images: this.#telegram.photos.slice(before.images),
                paintings: this.#paintings.slice(before.paintings),
                left: this.#telegram.left.slice(before.left),
                memoryCalls: this.#calls.slice(before.calls),
                requestedHosts: this.#requestedHosts.slice(before.hosts),
                modelUses: this.#modelUses.slice(before.modelUses),
                decisions: this.#decisions.slice(before.decisions),
                enrolled: this.#enrolled().filter((id) => !before.enrolled.includes(id)),
                people: this.#assistant.people,
                commands: this.#commands.slice(before.commands),
                log: this.#log.slice(before.log),
                queued: this.#queued(),
                unfinished: this.#read(
                    'SELECT id FROM assistant_requests WHERE finished_at IS NULL',
                ).length,
                reminders: this.#reminders(),
                remindersBefore: before.reminders,
                brief: this.#brief(),
                briefBefore: before.brief,
                createdEvents: [...this.#google.events.values()].filter(
                    ({ id }) => !before.events.has(id),
                ),
                googleAnswers: this.#google.answered - before.googleAnswers,
                permissionChanges: this.#permissionChanges().slice(before.permissionChanges),
                webSearches: this.#webSearches.slice(before.webSearches),
                webPages: this.#webPages,
                profiles: this.#profileRows(),
                profilesBefore: before.profiles,
                profileReads: this.#profileReads.slice(before.profileReads),
                trustedChats: await this.#trustedChats(),
                trustedChatsBefore: before.trustedChats,
                tour: this.#tour(),
                tourBefore: before.tour,
                terminal: this.#terminal,
            };
            // Holds for every story, whether or not it speaks about sending.
            const reminded = turned('delivered', happened).map(({ chatId }) => chatId);
            const isBriefDue = happened.brief?.lastDate !== before.brief?.lastDate;
            const tourPostings = tourPostingsIn(happened);
            for (const message of [
                ...happened.sent,
                ...happened.files,
                ...happened.images,
            ]) {
                const { chatId } = message;
                const isExpected =
                    tourPostings.take(message) ||
                    this.#pinged.has(chatId) ||
                    reminded.includes(chatId) ||
                    (isBriefDue && chatId === String(people.owner.id));
                assert.ok(isExpected, `the bot spoke unasked in ${chatName(chatId)}`);
            }
            for (const observe of observations) {
                this.steps.note(...observe(happened));
            }
        });
    }

    #tour(): TourRow | undefined {
        const [tour] = this.#read<TourRow>(
            'SELECT chat_id AS chatId, step, posted FROM demo_tours',
        );
        return tour === undefined ? undefined : { ...tour };
    }

    async #runs(): Promise<void> {
        await runAssistantOnce(this.#assistant);
        // The next poll confirms what was handled, as the running loop does.
        assert.equal(await runAssistantOnce(this.#assistant), 0);
        assert.equal(this.#telegram.pendingCount, 0);
    }

    #queued(): InboundUpdate[] {
        const folder = spoolFolder(this.#store);
        const names = readdirSync(this.#store, { recursive: true, encoding: 'utf8' });
        return names
            .map((name) => join(this.#store, name))
            .filter((path) => path.startsWith(join(folder, '/')))
            .map((path) => JSON.parse(readFileSync(path, 'utf8')) as InboundUpdate);
    }

    #read<Row>(sql: string): Row[] {
        if (this.#holder !== undefined) {
            // Only the one who holds the lock can look into the store.
            return this.#holder.prepare(sql).all() as Row[];
        }
        createChatMemory(this.#store).list(ChatScope.of({ channel: 'world', chatId: 'opens' }));
        const database = new DatabaseSync(join(this.#store, 'knowledge.sqlite'), { readOnly: true });
        try {
            return database.prepare(sql).all() as Row[];
        } finally {
            database.close();
        }
    }

    #rows(): StoredRow[] {
        return this.#read<StoredRow>(`
            SELECT records.id, message_sources.chat_id AS chatId,
                   records.source_type AS sourceType, message_sources.role,
                   records.normalized_text AS text,
                   message_sources.author_id AS authorId,
                   message_sources.author_name AS authorName,
                   message_sources.sent_at AS sentAt, message_sources.origin
            FROM records LEFT JOIN message_sources ON record_id = records.id
            ORDER BY records.internal_id
        `);
    }

    #reminders(): ReminderRow[] {
        return this.#read<ReminderRow>(`
            SELECT id, chat_id AS chatId, text, due_at AS dueAt, state
            FROM reminders ORDER BY due_at, internal_id
        `);
    }

    #brief(): BriefRow | undefined {
        return this.#read<BriefRow>('SELECT time, last_date AS lastDate FROM brief_schedule')[0];
    }

    #profileRows(): ProfileRow[] {
        return this.#read<ProfileRow>(`
            SELECT id, person_id AS personId, record_id AS recordId, text
            FROM profile_entries ORDER BY internal_id
        `).map((row) => ({ ...row }));
    }

    /** The groups with known members in which the code itself sees only trusted people. */
    async #trustedChats(): Promise<string[]> {
        const trusted: string[] = [];
        for (const chatId of this.#telegram.members.keys()) {
            if (await isTrustedChat({ channel: 'telegram', chatId }, this.#assistant)) {
                trusted.push(chatId);
            }
        }
        return trusted;
    }

    #permissionChanges(): PermissionChangeRow[] {
        return this.#read<PermissionChangeRow>(`
            SELECT person_id AS personId, author_id AS authorId, after
            FROM permission_changes ORDER BY rowid
        `);
    }

    /** User ids of everyone with stored permissions. */
    #enrolled(): string[] {
        return this.#read<{ id: string }>(
            'SELECT person_id AS id FROM person_permissions ORDER BY rowid',
        ).map(({ id }) => id);
    }

    #activeChats(): number {
        return this.#read('SELECT * FROM chats').length;
    }

    /** When: memory is searched without a chat identity. */
    searchesMemoryWithoutChat(query: string): void {
        this.steps.during(() => {
            const before = this.#calls.length;
            try {
                // The types forbid this call; the store must refuse it anyway.
                this.#assistant.memory.search(undefined as unknown as ChatScope, query);
            } catch (error) {
                if (!(error instanceof MissingChatIdentityError)) {
                    throw error;
                }
                this.steps.note('the search is refused: no chat identity');
            }
            const calls = this.#calls.slice(before);
            assert.equal(calls.length, 1);
            if (calls.every((call) => call.returned.length === 0)) {
                this.steps.note('no memory is read');
            }
        });
    }

    /** When: the memory store contract runs against the configured store. */
    runsMemoryContract(): void {
        this.steps.during(() => {
            chatMemoryContract.forEach((clause, index) => {
                const root = join(this.#root, `contract-${String(index)}`);
                mkdirSync(root);
                clause.check(() => createChatMemory(root));
                this.steps.note(`the store ${clause.claim}`);
            });
        });
    }

    /** When: the model provider contract runs against every provider. */
    async runsModelContract(): Promise<void> {
        await this.steps.during(async () => {
            for (const model of [...mainModels].sort()) {
                for (const { check } of modelProviderContract) {
                    await check(openWithModel(model));
                }
                this.steps.note(`${model} passes the model provider contract`);
            }
        });
    }

    close(): void {
        this.#instance?.release();
        this.#holder?.close();
        rmSync(this.#root, { recursive: true, force: true });
    }
}
