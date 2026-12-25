import { strict as assert } from 'node:assert';

import {
    bindFeature,
    featurePathOf,
    readFeature,
    type ScenarioSpec,
} from '../support/features.js';
import {
    AssistantWorld,
    chats,
    countingSources,
    finding,
    importingInto,
    keepingAuthorsAndDates,
    namingImportedSources,
    people,
    refusing,
    rejectingFile,
    reportingImport,
    searching,
    type ExportedMessage,
} from './world/assistant-world.js';

const fileName = 'result.json';
const question = 'why did we cut the food budget?';

/** The export of the first scenario; the others speak of "the export above". */
const exported = readFeature(featurePathOf(import.meta.url))
    .scenarios.flatMap(({ blocks }) => blocks)
    .filter(({ given }) => given === `the file ${fileName} holds`)
    .map(({ text }) => text)
    .join();

async function play(
    spec: ScenarioSpec,
    act: (world: AssistantWorld) => Promise<void>,
): Promise<void> {
    const world = new AssistantWorld();
    try {
        await act(world);
        assert.deepEqual(world.steps.byStep(), spec.outcomes());
    } finally {
        world.close();
    }
}

bindFeature(import.meta.url, (scenario) => {
    scenario('Imports an export attached to the chat', (spec) =>
        play(spec, async (world) => {
            const { messages } = JSON.parse(exported) as { messages: ExportedMessage[] };
            await world.ownerAddsBotTo(chats.family);
            world.hasNoMemory(chats.family);
            await world.when(
                () => {
                    world.attachesForImport(chats.family, people.owner, fileName, exported);
                },
                importingInto(chats.family),
                keepingAuthorsAndDates(messages),
                reportingImport,
            );
        }),
    );

    scenario('Answers from imported history with sources', (spec) =>
        play(spec, async (world) => {
            await world.ownerImported(chats.family, fileName, exported);
            world.modelCites('Rent', 'food budget');
            await world.when(
                () => {
                    world.mentions(chats.family, people.owner, question);
                },
                countingSources,
                namingImportedSources,
            );
        }),
    );

    scenario('Importing the same export twice adds nothing', (spec) =>
        play(spec, async (world) => {
            await world.ownerImported(chats.family, fileName, exported);
            await world.when(
                () => {
                    world.attachesForImport(chats.family, people.owner, fileName, exported);
                },
                importingInto(chats.family),
                reportingImport,
            );
        }),
    );

    scenario('Imports only into the chat it was attached to', (spec) =>
        play(spec, async (world) => {
            await world.ownerImported(chats.family, fileName, exported);
            await world.when(
                () => {
                    world.writes(chats.private, people.owner, question);
                },
                searching,
                finding,
            );
        }),
    );

    scenario('Refuses an import from someone who is not the owner', (spec) =>
        play(spec, async (world) => {
            await world.ownerAddsBotTo(chats.family);
            await world.when(
                () => {
                    world.attachesForImport(chats.family, people.wife, fileName, exported);
                },
                refusing,
                importingInto(chats.family),
            );
        }),
    );

    scenario('Rejects a file that is not a Telegram export', (spec) =>
        play(spec, async (world) => {
            await world.ownerAddsBotTo(chats.family);
            const notes = JSON.stringify({ title: 'Notes', items: ['buy milk'] });
            await world.when(
                () => {
                    world.attachesForImport(chats.family, people.owner, 'notes.json', notes);
                },
                rejectingFile,
                importingInto(chats.family),
            );
        }),
    );
});
