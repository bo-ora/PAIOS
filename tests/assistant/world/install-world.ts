import { strict as assert } from 'node:assert';

import { StepLog } from '../../support/step-log.js';
import { CleanMachine } from '../../paios/clean-machine.js';
import { LoopbackTelegram } from '../../paios/loopback.js';
import { setupSteps, type GuideSystem } from '../../paios/setup-guide.js';
import { people } from './assistant-world.js';

/** A new machine, and an owner who does what the usage guide says and no more. */
export class InstallWorld {
    readonly steps = new StepLog();
    readonly #system: GuideSystem;
    readonly #telegram: LoopbackTelegram;
    readonly #machine: CleanMachine;

    private constructor(system: GuideSystem, telegram: LoopbackTelegram, machine: CleanMachine) {
        this.#system = system;
        this.#telegram = telegram;
        this.#machine = machine;
    }

    static async open(system: GuideSystem): Promise<InstallWorld> {
        const telegram = new LoopbackTelegram();
        await telegram.listen();
        try {
            return new InstallWorld(system, telegram, await CleanMachine.open(system, telegram));
        } catch (error) {
            await telegram.close();
            throw error;
        }
    }

    async close(): Promise<void> {
        await this.#machine.close();
        await this.#telegram.close();
    }

    async followsGuide(): Promise<void> {
        await this.steps.during(async () => {
            const machine = this.#machine;
            const steps = setupSteps(this.#system);
            assert.deepEqual(
                steps.map(({ number }) => number),
                steps.map((_, index) => index + 1),
            );
            const printed: string[] = [];
            for (const step of steps) {
                printed.push(
                    ...(await machine.follow(step, {
                        TELEGRAM_BOT_TOKEN: this.#telegram.telegram.token,
                        TELEGRAM_OWNER_ID: String(people.owner.id),
                        PAIOS_TIME_ZONE: 'Europe/Kyiv',
                        PAIOS_WHISPER_MODEL_PATH: undefined,
                    })),
                );
            }
            const lines = printed.join('\n').split('\n');
            if (lines.includes('Assistant: ready') && lines.includes('Environment check: passed')) {
                this.steps.note('the environment check passes');
            }
            const isPolling = this.#telegram.requests.some((path) => path.includes('/getUpdates'));
            if (lines.includes('ready') && machine.pid !== undefined && isPolling) {
                this.steps.note('the command reports: ready');
            }
            assert.equal(machine.changes(), '', 'the setup changes no tracked file');
        });
    }
}
