import { strict as assert } from 'node:assert';

import { bindFeature, type ScenarioSpec } from '../support/features.js';
import {
    AssistantWorld,
    chats,
    leaving,
    people,
    sending,
    storing,
    transcribing,
} from './world/assistant-world.js';

/** The bot and the family share a chat; each story starts from there. */
async function inFamilyChat(
    spec: ScenarioSpec,
    play: (world: AssistantWorld) => Promise<void>,
): Promise<void> {
    const world = new AssistantWorld();
    try {
        await world.ownerAddsBotTo(chats.family);
        await play(world);
        assert.deepEqual(world.steps.byStep(), spec.outcomes());
    } finally {
        world.close();
    }
}

bindFeature(import.meta.url, (scenario) => {
    scenario('Stores a message without replying', (spec) =>
        inFamilyChat(spec, (world) =>
            world.when(
                () => {
                    world.writes(
                        chats.family,
                        people.owner,
                        'We agreed to keep the food budget at 600 a month',
                    );
                },
                storing,
                sending,
            ),
        ),
    );

    scenario('Replies when mentioned', (spec) =>
        inFamilyChat(spec, (world) =>
            world.when(
                () => {
                    world.mentions(chats.family, people.owner, 'what is our food budget?');
                },
                storing,
                sending,
            ),
        ),
    );

    scenario('Replies to a reply to its own message', (spec) =>
        inFamilyChat(spec, async (world) => {
            await world.botHasSpokenIn(chats.family);
            await world.when(() => {
                world.repliesToBot(chats.family, people.wife, 'thank you, that helps');
            }, sending);
        }),
    );

    scenario('Answers every message in the private chat', (spec) =>
        inFamilyChat(spec, (world) =>
            world.when(() => {
                world.writes(chats.private, people.owner, 'what is planned for today?');
            }, sending),
        ),
    );

    scenario('Stores a voice message as text', (spec) =>
        inFamilyChat(spec, (world) =>
            world.when(
                () => {
                    world.sendsVoice(chats.family, people.wife, 'buy rice and lentils');
                },
                transcribing,
                storing,
                sending,
            ),
        ),
    );

    scenario('Stays out of a chat the owner did not add it to', (spec) =>
        inFamilyChat(spec, (world) =>
            world.when(
                () => {
                    world.addsBotTo(chats.newGroup, people.stranger);
                },
                leaving,
                storing,
            ),
        ),
    );
});
