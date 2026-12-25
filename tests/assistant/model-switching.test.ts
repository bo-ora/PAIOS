import { strict as assert } from 'node:assert';

import type { MainModel } from '../../src/paios/synthesis/select.js';
import { bindFeature, type ScenarioSpec } from '../support/features.js';
import {
    asking,
    AssistantWorld,
    callingNoModel,
    chats,
    keepingMemory,
    keepingSource,
    loggingLimit,
    namingMainModel,
    people,
    refusing,
    sending,
    sparingClaude,
    stayingLocal,
    storing,
    storingLocally,
    tellingLimit,
} from './world/assistant-world.js';

const plans = 'what is planned for today?';

/** The assistant runs with this main model; the owner's chat holds a plan. */
async function withMainModel(
    spec: ScenarioSpec,
    model: MainModel,
    play: (world: AssistantWorld) => Promise<void>,
): Promise<void> {
    const world = new AssistantWorld();
    try {
        world.mainModelIs(model);
        world.remembers(String(chats.private.id), '1', 'planned for today: the dentist at 15:00', {
            from: people.owner,
        });
        await play(world);
        assert.deepEqual(world.steps.byStep(), spec.outcomes());
    } finally {
        world.close();
    }
}

function asksInPrivate(world: AssistantWorld, question: string): () => void {
    return () => {
        world.writes(chats.private, people.owner, question);
    };
}

bindFeature(import.meta.url, (scenario) => {
    scenario('Answers through the Claude Code subscription', (spec) =>
        withMainModel(spec, 'claude-subscription', (world) =>
            world.when(asksInPrivate(world, plans), asking(plans), sending),
        ),
    );

    scenario('Answers through the Codex subscription', (spec) =>
        withMainModel(spec, 'codex-subscription', (world) =>
            world.when(asksInPrivate(world, plans), asking(plans), sending),
        ),
    );

    scenario('Answers through a local model with the network off', (spec) =>
        withMainModel(spec, 'local', (world) => {
            const question = 'what did I note yesterday?';
            world.internetIsUnreachable();
            world.remembers(String(chats.private.id), '2', 'note: the plumber comes on Friday', {
                from: people.owner,
                on: '2026-11-30',
            });
            return world.when(
                asksInPrivate(world, question),
                asking(question),
                stayingLocal,
                sending,
            );
        }),
    );

    scenario('Switches provider by changing one setting', (spec) =>
        withMainModel(spec, 'claude-subscription', (world) =>
            world.when(
                () => {
                    world.mainModelIs('codex-subscription');
                    // Which provider is used shows only when something is asked.
                    world.writes(chats.private, people.owner, plans);
                },
                keepingSource,
                asking(plans),
                keepingMemory,
            ),
        ),
    );

    scenario('Keeps every provider to the same contract', async (spec) => {
        const world = new AssistantWorld();
        try {
            await world.runsModelContract();
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });

    scenario('Stores messages without a model whatever the main model is', (spec) =>
        withMainModel(spec, 'claude-subscription', async (world) => {
            await world.ownerAddsBotTo(chats.family);
            await world.when(
                () => {
                    world.writes(chats.family, people.wife, 'the plumber comes on Friday');
                },
                storingLocally,
                callingNoModel,
                sparingClaude,
            );
        }),
    );

    scenario('Tells the person when the provider\'s limit is reached', (spec) =>
        withMainModel(spec, 'claude-subscription', (world) => {
            const resetsAt = world.limitIsReached();
            return world.when(
                asksInPrivate(world, plans),
                storing,
                loggingLimit,
                tellingLimit(resetsAt),
            );
        }),
    );

    scenario('Keeps the memory store to its contract', (spec) => {
        const world = new AssistantWorld();
        try {
            world.runsMemoryContract();
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });

    scenario('Keeps personal content local unless the owner chose a cloud model', (spec) =>
        withMainModel(spec, 'local', async (world) => {
            const question = 'what is the food budget?';
            await world.ownerAddsBotTo(chats.family);
            world.remembers(String(chats.family.id), '1', 'The food budget is 600 a month', {
                from: people.wife,
            });
            await world.when(
                () => {
                    world.mentions(chats.family, people.wife, question);
                },
                asking(question),
                stayingLocal,
            );
            world.modelReads('model');
            await world.when(
                () => {
                    world.mentions(
                        chats.family,
                        people.wife,
                        'use the Claude Code subscription for this chat',
                    );
                },
                refusing,
                namingMainModel,
            );
        }),
    );
});
