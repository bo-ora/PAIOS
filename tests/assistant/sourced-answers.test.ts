import { strict as assert } from 'node:assert';

import { bindFeature, type ScenarioSpec } from '../support/features.js';
import {
    admittingNothing,
    AssistantWorld,
    chats,
    citingTheWeb,
    countingChatSources,
    countingSources,
    linkingWebSources,
    namingSources,
    people,
    sending,
    type Observation,
} from './world/assistant-world.js';

const family = String(chats.family.id);

/** The owner asks the family chat, which holds what `given` puts there. */
async function ownerAsks(
    spec: ScenarioSpec,
    given: (world: AssistantWorld) => void,
    question: string,
    ...observations: Observation[]
): Promise<void> {
    const world = new AssistantWorld();
    try {
        await world.ownerAddsBotTo(chats.family);
        // Never part of an answer: the family chat cannot see it.
        world.remembers(String(chats.private.id), '1', 'Lyon hotel: my own flight notes');
        given(world);
        await world.when(() => {
            world.mentions(chats.family, people.owner, question);
        }, sending, ...observations);
        assert.deepEqual(world.steps.byStep(), spec.outcomes());
    } finally {
        world.close();
    }
}

bindFeature(import.meta.url, (scenario) => {
    scenario('Cites the message a decision came from', (spec) =>
        ownerAsks(
            spec,
            (world) => {
                world.remembers(family, '1', "Let's fly to Lyon on 14 May", {
                    from: people.wife,
                    on: '2026-11-02',
                });
                // Next to it, but no part of the answer.
                world.remembers(family, '2', 'the plumber comes on Friday', {
                    from: people.owner,
                    on: '2026-11-03',
                });
                world.modelCites('Lyon');
            },
            'when do we fly to Lyon?',
            countingSources,
            namingSources,
        ),
    );

    scenario('Cites every message it used', (spec) =>
        ownerAsks(
            spec,
            (world) => {
                world.remembers(family, '1', 'Hotel budget is 120 a night', {
                    from: people.owner,
                    on: '2026-11-03',
                });
                world.remembers(family, '2', 'We stay four nights', {
                    from: people.wife,
                    on: '2026-11-05',
                });
                world.modelCites('120 a night', 'four nights');
            },
            'how much will the hotel cost?',
            countingSources,
            namingSources,
        ),
    );

    scenario('Says so when the chat holds nothing on the question', (spec) =>
        ownerAsks(
            spec,
            (world) => {
                world.remembers(family, '1', 'the plumber comes on Friday', {
                    from: people.wife,
                });
            },
            'when do we fly to Lyon?',
            countingSources,
            admittingNothing,
        ),
    );

    scenario('Marks web results apart from chat memory', async (spec) => {
        const world = new AssistantWorld();
        try {
            await world.ownerAddsBotTo(chats.family);
            world.remembers(family, '1', "Let's fly to Lyon on 14 May", {
                from: people.wife,
                on: '2026-11-02',
            });
            world.webHolds(
                { title: 'Flights in May', url: 'https://flights.example/lyon?day=14' },
                { title: 'Lyon by train', url: 'https://trains.example/lyon' },
            );
            world.modelReads('web search');
            world.modelCites("Let's fly to Lyon", 'Flights in May');
            await world.when(
                () => {
                    world.mentions(chats.family, people.owner, 'find flights for our Lyon date');
                },
                countingChatSources,
                citingTheWeb,
                linkingWebSources,
            );
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });
});
