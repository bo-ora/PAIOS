import { strict as assert } from 'node:assert';

import { bindFeature } from '../support/features.js';
import {
    AssistantWorld,
    chats,
    emptyingQueue,
    loggingFailure,
    people,
    queueing,
    storing,
} from './world/assistant-world.js';
import { InstallWorld } from './world/install-world.js';
import { ProcessWorld } from './world/process-world.js';

bindFeature(import.meta.url, (scenario) => {
    scenario('Starts everything with one command', async (spec) => {
        const world = await ProcessWorld.open();
        try {
            await world.runsStart();

            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            await world.close();
        }
    });

    scenario('Refuses to start on a broken environment', async (spec) => {
        const world = await ProcessWorld.open();
        try {
            world.lacksBotToken();

            await world.runsStart();

            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            await world.close();
        }
    });

    scenario('Stops everything with one command', async (spec) => {
        const world = await ProcessWorld.open();
        try {
            await world.isRunning();

            await world.runsStopDuringAnswer();

            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            await world.close();
        }
    });

    scenario('Reports its health', async (spec) => {
        const world = await ProcessWorld.open();
        try {
            await world.isRunning();
            await world.localModelStops();

            const { exitCode } = await world.runsStatus();

            assert.equal(exitCode, 1);
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            await world.close();
        }
    });

    scenario('Documents every setting', async (spec) => {
        const world = await ProcessWorld.open();
        try {
            await world.checksConfigurationReference();

            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            await world.close();
        }
    });

    scenario('Keeps secrets out of Git and logs', async (spec) => {
        const world = await ProcessWorld.open();
        try {
            const secrets = await world.hasRunWithRealConfiguration();

            await world.checksForSecrets(secrets);

            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            await world.close();
        }
    });

    scenario('Loses no message while a component is down', async (spec) => {
        const world = new AssistantWorld();
        try {
            await world.ownerAddsBotTo(chats.family);
            world.storeIsLocked();

            await world.when(
                () => {
                    world.writes(
                        chats.family,
                        people.owner,
                        'We agreed to keep the food budget at 600 a month',
                    );
                },
                queueing,
                loggingFailure,
            );
            await world.when(() => {
                world.releasesStore();
            }, storing, emptyingQueue);

            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });

    scenario('Catches up on messages sent while the system was off', async (spec) => {
        const world = await ProcessWorld.open();
        try {
            await world.isRunning();
            await world.servesChat(chats.family);
            await world.isStopped();
            world.writes(chats.family, people.wife, 'buy rice and lentils');

            await world.startsWithMessagesWaiting(chats.family, 'buy rice and lentils');

            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            await world.close();
        }
    });

    scenario('Starts again after the machine restarts', async (spec) => {
        const world = await ProcessWorld.open();
        try {
            await world.startsAtLogin();
            await world.isRunning();

            await world.machineRestartsAndOwnerLogsIn();

            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            await world.close();
        }
    });

    scenario('Installs on a clean machine from the guide', async (spec) => {
        const world = await InstallWorld.open('macOS');
        try {
            await world.followsGuide();

            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            await world.close();
        }
    });
});
