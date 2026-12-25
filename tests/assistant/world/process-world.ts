import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

import { ChatScope, createChatMemory } from '../../../src/paios/knowledge/chat-memory.js';
import { addNote } from '../../../src/paios/knowledge/records.js';
import { createReminderStore } from '../../../src/paios/scheduler/reminders.js';
import { passedOnVariables, secretSettings, setting } from '../../../src/paios/settings.js';
import { StepLog } from '../../support/step-log.js';
import { environmentReads } from '../../paios/environment-reads.js';
import type { FakeChat, FakeSender } from '../../paios/fake-telegram.js';
import {
    checkout,
    describedInGuide,
    readTemplate,
    tokenShapes,
} from '../../paios/settings-documents.js';
import { trackedPaths } from '../../paios/tracked-files.js';
import { isAlive, RunningSystem, until, type Finished } from '../../paios/running-system.js';
import { chatName, chats, people } from './assistant-world.js';

/** Text of the length and the letters that services make tokens of. */
function randomText(length: number): string {
    return randomBytes(length).toString('base64url').slice(0, length);
}

function filesIn(folder: string): string[] {
    return readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name));
}

/** Of a link, Git keeps the path only; the file it leads to is listed itself. */
function trackedFiles(root: string): string[] {
    return trackedPaths(root)
        .map((path) => join(root, path))
        .filter((path) => lstatSync(path).isFile());
}

function isIgnored(root: string, path: string): boolean {
    return spawnSync('git', ['check-ignore', '--quiet', '--', path], { cwd: root }).status === 0;
}

/**
 * The assistant as the owner meets it at the machine: real commands and a real
 * background process, with Telegram and the local model on loopback. A line is
 * told when the command says it and the world outside the command agrees.
 */
export class ProcessWorld {
    readonly steps = new StepLog();
    readonly #system: RunningSystem;

    private constructor(system: RunningSystem) {
        this.#system = system;
    }

    static async open(): Promise<ProcessWorld> {
        return new ProcessWorld(await RunningSystem.open());
    }

    async close(): Promise<void> {
        await this.#system.close();
    }

    // ---- Given ----

    lacksBotToken(): void {
        this.#system.settings({ TELEGRAM_BOT_TOKEN: undefined });
    }

    async isRunning(): Promise<void> {
        const { exitCode, stderr } = await this.#system.run('start');
        assert.equal(exitCode, 0, `${stderr}${this.#system.log}`);
    }

    async isStopped(): Promise<void> {
        const { exitCode, stderr } = await this.#system.run('stop');
        assert.equal(exitCode, 0, stderr);
    }

    /** The bot is in the chat, and the assistant has taken note of it. */
    async servesChat(chat: FakeChat): Promise<void> {
        const { telegram } = this.#system.telegram;
        telegram.membership(chat, people.owner, 'left', 'member');
        await until(() => telegram.pendingCount === 0, 'the bot knows the chat');
    }

    async localModelStops(): Promise<void> {
        await this.#system.model.close();
    }

    /** Sent while nobody listens, so Telegram keeps it. */
    writes(chat: FakeChat, person: FakeSender, text: string): void {
        this.#system.telegram.telegram.message(chat, person, { text });
    }

    /** Secrets as the services make them, new each time, in a checkout with the real ignore rules. */
    async hasRunWithRealConfiguration(): Promise<readonly string[]> {
        const system = this.#system;
        const { telegram } = system.telegram;
        telegram.token = `${String(randomInt(100_000_000, 1_000_000_000))}:AA${randomText(33)}`;
        const secrets = {
            TELEGRAM_BOT_TOKEN: telegram.token,
            GOOGLE_CLIENT_SECRET: `GOCSPX-${randomText(28)}`,
            GOOGLE_REFRESH_TOKEN: `1//0${randomText(60)}`,
            CLAUDE_CODE_OAUTH_TOKEN: `sk-ant-oat01-${randomText(60)}`,
        };
        assert.deepEqual(Object.keys(secrets).sort(), [...secretSettings].sort());
        copyFileSync(join(checkout, '.gitignore'), join(system.root, '.gitignore'));
        system.settings({ ...secrets, GOOGLE_CLIENT_ID: '1-a.apps.googleusercontent.com' });

        const said: string[] = [];
        const run = async (command: string): Promise<void> => {
            const { exitCode, stdout, stderr } = await system.run(command);
            assert.equal(exitCode, 0, `${stderr}${system.log}`);
            said.push(stdout, stderr);
        };
        await run('autostart on');
        await run('start');
        // The address of a failed request has the token in it.
        telegram.failing.add('getUpdates');
        this.writes(chats.private, people.owner, '/ask car plate');
        await until(() => system.log.includes('502'), 'a failure is logged');
        telegram.failing.clear();
        await until(() => system.log.includes('"handled"'), 'the question is logged');
        await run('status');
        await run('stop');
        assert.ok(
            system.telegram.requests.some((path) => path.includes(telegram.token)),
            'the token was in use',
        );
        for (const secret of Object.values(secrets)) {
            assert.ok(!said.join('').includes(secret), 'a command shows a secret');
        }
        return Object.values(secrets);
    }

    async startsAtLogin(): Promise<void> {
        const { exitCode, stderr } = await this.#system.run('autostart on');
        assert.equal(exitCode, 0, stderr);
    }

    // ---- When ----

    /** The settings the code reads, the template, and the guide side by side. */
    async checksConfigurationReference(): Promise<void> {
        await this.steps.during(() => {
            const { names, strays } = environmentReads(
                join(checkout, 'src'),
                join('paios', 'settings.ts'),
            );
            const settings: string[] = Object.values(setting);
            const template = readTemplate();
            assert.deepEqual(strays, [], 'only settings.ts names environment variables');
            const inTemplate = new Set([...template.values.keys(), ...template.passedOn]);
            const read = new Set([...names, ...settings, ...passedOnVariables]);
            assert.ok(names.has('TELEGRAM_BOT_TOKEN') && names.has('PATH'));
            assert.deepEqual(
                settings.filter((name) => !names.has(name)),
                [],
                'a setting that nothing reads',
            );
            assert.deepEqual([...read].filter((name) => !inTemplate.has(name)), []);
            assert.deepEqual(settings.filter((name) => !template.values.has(name)), []);
            // Nor does it offer one that nothing reads.
            assert.deepEqual([...inTemplate].filter((name) => !read.has(name)), []);
            this.steps.note('every environment variable the code reads is in .env.example');

            const described = describedInGuide();
            assert.deepEqual([...inTemplate].filter((name) => !described.has(name)), []);
            this.steps.note(
                'every variable in .env.example has a description in the usage guide',
            );

            for (const name of secretSettings) {
                assert.match(template.values.get(name) ?? '', /^$|replace-with-/, name);
            }
            for (const shape of tokenShapes) {
                assert.doesNotMatch(template.text, shape);
            }
            // Ids of people are made of zeros.
            assert.doesNotMatch(template.text, /\b(?!0{8})\d{8,}/);
            this.steps.note('.env.example holds no real secret');
            return Promise.resolve();
        });
    }

    async checksForSecrets(secrets: readonly string[]): Promise<void> {
        await this.steps.during(() => {
            const { root, dataRoot, home } = this.#system;
            const holdsSecret = (path: string): boolean => {
                const text = readFileSync(path, 'latin1');
                return secrets.some((secret) => text.includes(secret));
            };
            const settingsFile = join('.local', 'secrets.env');
            assert.ok(secrets.length > 0 && holdsSecret(join(root, settingsFile)));

            // Whatever Git would take of a checkout in use.
            execFileSync('git', ['add', '--all'], { cwd: root });
            const tracked = trackedFiles(root);
            assert.ok(tracked.includes(join(root, '.gitignore')));
            const looksReal = trackedFiles(checkout).filter((path) => {
                const text = readFileSync(path, 'latin1');
                return tokenShapes.some((shape) => shape.test(text));
            });
            assert.deepEqual(looksReal, []);
            assert.deepEqual(tracked.filter(holdsSecret), []);
            this.steps.note('no secret is in a tracked file');

            const logs = filesIn(join(dataRoot, 'run'));
            assert.ok(logs.some((path) => path.endsWith('assistant.log')));
            const written = [...logs, ...filesIn(home)];
            assert.ok(written.length > logs.length, 'the login service is written');
            assert.deepEqual(written.filter(holdsSecret), []);
            this.steps.note('no secret is in a log file');

            if (isIgnored(root, settingsFile) && isIgnored(checkout, settingsFile)) {
                this.steps.note('the configuration file is ignored by Git');
            }
            return Promise.resolve();
        });
    }

    async machineRestartsAndOwnerLogsIn(): Promise<void> {
        const system = this.#system;
        const { pid: before } = system;
        await system.crash();
        assert.equal((await system.run('status')).exitCode, 1);
        await this.steps.during(async () => {
            const polls = system.telegram.requests.length;
            const started = system.logIn();
            assert.equal(started.length, 1);
            await until(() => system.pid !== before, 'the assistant is there again');
            assert.equal(system.pid, started[0]);
            let status: Finished | undefined;
            await until(async () => {
                status = await system.run('status');
                return status.exitCode === 0;
            }, `every component is well: ${system.log}`);
            const lines = status?.stdout.split('\n') ?? [];
            const well = [
                'bot: connected',
                'scheduler: running',
                'knowledge store: open',
                'local model service: reachable',
            ];
            await this.#seesSchedulerDeliver();
            if (well.every((line) => lines.includes(line))) {
                this.steps.note('every component is running');
            }
            const since = system.telegram.requests.slice(polls);
            if (since.some((path) => path.includes('/getUpdates'))) {
                this.steps.note('the bot is connected to Telegram');
            }
        });
    }

    async runsStart(): Promise<void> {
        await this.steps.during(async () => {
            const { telegram, model } = this.#system;
            const finished = await this.#system.run('start');
            const { exitCode, stdout, stderr } = finished;
            const failure = /^- (\w+ is not set)/m.exec(stderr)?.[1];
            if (failure !== undefined) {
                this.steps.note(`the environment check fails: ${failure}`);
                await delay(300);
                if (
                    telegram.requests.length === 0 &&
                    !existsSync(this.#system.dataRoot) &&
                    this.#system.pid === undefined
                ) {
                    this.steps.note('no component is started');
                }
                if (exitCode !== 0) {
                    this.steps.note('the command exits with an error');
                }
                return;
            }
            assert.equal(exitCode, 0, `${stderr}${this.#system.log}`);
            const { pid } = this.#system;
            assert.ok(pid !== undefined && isAlive(pid));
            await this.#seesSchedulerDeliver();
            const told: [string, boolean, string][] = [
                ['Environment check: passed', true, 'the environment check passes'],
                [
                    'Knowledge store: open',
                    existsSync(join(this.#system.dataRoot, 'knowledge.sqlite')),
                    'the knowledge store is open',
                ],
                [
                    'Local model service: reachable',
                    model.requests.includes('/api/tags'),
                    'the local model service is reachable',
                ],
                ['Scheduler: running', true, 'the scheduler is running'],
                [
                    'Bot: connected',
                    telegram.requests.some((path) => path.includes('/getUpdates')),
                    'the bot is connected to Telegram',
                ],
                ['ready', true, 'the command reports: ready'],
            ];
            const lines = stdout.split('\n');
            for (const [line, isSo, tale] of told) {
                if (lines.includes(line) && isSo) {
                    this.steps.note(tale);
                }
            }
        });
    }

    /** While the model works on an answer, so that there is something to lose. */
    async runsStopDuringAnswer(): Promise<void> {
        const { telegram, model, dataRoot } = this.#system;
        const { pid } = this.#system;
        assert.ok(pid !== undefined);
        addNote(dataRoot, { title: 'Car', content: 'the car plate is AA1234' });
        let letAnswer = (): void => undefined;
        model.held = new Promise((resolve) => {
            letAnswer = resolve;
        });
        this.writes(chats.private, people.owner, '/ask car plate');
        await until(() => model.answering === 1 && telegram.polls === 1, 'the model is at work');

        await this.steps.during(async () => {
            const stopping = this.#system.run('stop');
            await until(() => telegram.polls === 0, 'the long poll is given up');
            letAnswer();
            const { exitCode, stderr } = await stopping;
            assert.equal(exitCode, 0, stderr);
            const requests = telegram.requests.length;
            await delay(300);
            if (telegram.polls === 0 && telegram.requests.length === requests) {
                this.steps.note('the bot is disconnected from Telegram');
            }
            if (!isAlive(pid) && this.#system.pid === undefined && model.open.length === 0) {
                this.steps.note('every component is stopped');
            }
            const [reply] = telegram.telegram.sent;
            const [unfinished] = this.#read<{ count: number }>(
                'SELECT count(*) AS count FROM assistant_requests WHERE finished_at IS NULL',
            );
            if (reply?.text.includes('AA1234') === true && unfinished?.count === 0) {
                this.steps.note('no message in progress is lost');
            }
        });
    }

    async runsStatus(): Promise<Finished> {
        let finished: Finished | undefined;
        await this.steps.during(async () => {
            finished = await this.#system.run('status');
            const parts = /^(bot|scheduler|knowledge store|local model service): /;
            this.steps.note(
                ...finished.stdout.split('\n').filter((line) => parts.test(line)),
            );
        });
        assert.ok(finished !== undefined);
        return finished;
    }

    /** The start command, and what became of the messages that were waiting. */
    async startsWithMessagesWaiting(chat: FakeChat, text: string): Promise<void> {
        await this.steps.during(async () => {
            const { telegram } = this.#system.telegram;
            assert.equal(telegram.pendingCount, 1);
            const sent = telegram.sent.length;
            await this.isRunning();
            await until(() => telegram.pendingCount === 0, 'the message is taken');
            const scope = ChatScope.of({ channel: 'telegram', chatId: String(chat.id) });
            const memory = createChatMemory(this.#system.dataRoot);
            for (const { id } of memory.list(scope)) {
                if (memory.get(scope, id)?.normalizedText === text) {
                    this.steps.note(
                        `the message is stored in the memory of ${chatName(String(chat.id))}`,
                    );
                }
            }
            // Stopping finishes whatever was begun, so nothing can follow later.
            await this.isStopped();
            if (telegram.sent.length === sent) {
                this.steps.note('the bot sends nothing');
            }
        });
    }

    /** A reminder that falls due while the system runs arrives, so the scheduler ticks. */
    async #seesSchedulerDeliver(): Promise<void> {
        const { sent } = this.#system.telegram.telegram;
        const text = `call the bank ${randomText(8)}`;
        createReminderStore(this.#system.dataRoot).add({
            source: text,
            workspace: { channel: 'telegram', chatId: String(chats.private.id) },
            authorId: String(people.owner.id),
            text,
            dueAt: new Date().toISOString(),
            timeZone: 'Europe/Kyiv',
        });
        await until(
            () =>
                sent.some(
                    (message) =>
                        message.chatId === String(chats.private.id) && message.text.includes(text),
                ),
            'the scheduler delivers a reminder',
        );
    }

    #read<Row>(sql: string): Row[] {
        const path = join(this.#system.dataRoot, 'knowledge.sqlite');
        const database = new DatabaseSync(path, { readOnly: true });
        try {
            return database.prepare(sql).all() as Row[];
        } finally {
            database.close();
        }
    }
}
