import { strict as assert } from 'node:assert';

import { bindFeature, type ScenarioTest } from '../support/features.js';
import {
    admittingNothing,
    AssistantWorld,
    chats,
    people,
    sealedTo,
    searching,
} from './world/assistant-world.js';
import {
    chartingPoints,
    namingAxes,
    sendingFile,
    sendingImage,
    showingStages,
    standingAlone,
    stayingCompact,
    takingForm,
    tracingTo,
    type ReportedPart,
} from './world/report-story.js';

const { owner, wife } = people;

/** Plays the story in a world of its own and compares what was told. */
function playing(play: (world: AssistantWorld) => Promise<void>): ScenarioTest {
    return async (spec) => {
        const world = new AssistantWorld();
        try {
            await play(world);
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    };
}

const plan = [
    'For Lyon we fly on 3 July at 09:30 from Boryspil',
    'In Lyon we stay at Hotel Bellecour for four nights',
    'On 5 July we take the train from Lyon to Annecy',
    'We fly home from Lyon on 7 July in the evening',
];

const stages: ReportedPart[] = [
    { heading: 'Flight there', details: 'Boryspil, 09:30', words: 'from Boryspil', date: '2027-07-03' },
    { heading: 'Hotel', details: 'Hotel Bellecour\nFour nights', words: 'Bellecour', date: '2027-07-03' },
    { heading: 'Day trip', details: 'Train to Annecy', words: 'Annecy', date: '2027-07-05' },
    { heading: 'Flight home', details: 'In the evening', words: 'fly home', date: '2027-07-07' },
];

const foodSpending = [
    { month: 'July', spent: '12 300' },
    { month: 'August', spent: '13 850' },
    { month: 'September', spent: '11 900' },
    { month: 'October', spent: '14 200' },
    { month: 'November', spent: '12 750' },
    { month: 'December', spent: '18 400' },
];

/** The family has discussed the trip, and the model can report on it. */
function planLyon(world: AssistantWorld): void {
    for (const [index, text] of plan.entries()) {
        world.remembers(String(chats.family.id), String(index + 1), text, {
            from: index % 2 === 0 ? owner : wife,
        });
    }
    world.modelReportsOn(...stages);
}

bindFeature(import.meta.url, (scenario) => {
    scenario(
        'Sends an interactive report as an HTML file',
        playing(async (world) => {
            planLyon(world);
            world.modelReads('reports', { form: 'overview', scope: 'topic', topic: 'Lyon plan' });
            await world.when(
                () => {
                    world.mentions(
                        chats.family,
                        owner,
                        'show our Lyon plan as an overview I can drill into',
                    );
                },
                sendingFile,
                standingAlone,
                showingStages,
            );
        }),
    );

    scenario(
        'Sends a chart as an image',
        playing(async (world) => {
            for (const [index, { month, spent }] of foodSpending.entries()) {
                world.remembers(
                    String(chats.family.id),
                    String(index + 1),
                    `Food spending in ${month}: ${spent} UAH`,
                );
            }
            world.modelReads('reports', { form: 'chart', scope: 'topic', topic: 'food spending' });
            world.modelCharts({
                title: 'Food spending',
                xTitle: 'Month',
                yTitle: 'Food, UAH',
                points: foodSpending.map(({ month, spent }) => ({
                    label: month,
                    values: spent,
                    words: `in ${month}:`,
                })),
            });
            await world.when(
                () => {
                    world.mentions(chats.family, owner, 'chart our food spending');
                },
                sendingImage,
                chartingPoints,
                namingAxes,
            );
        }),
    );

    scenario(
        'Picks the form from the request',
        playing(async (world) => {
            planLyon(world);
            world.modelReads('reports', { form: 'timeline', scope: 'topic', topic: 'Lyon trip' });
            await world.when(
                () => {
                    world.mentions(chats.family, owner, 'show the Lyon trip as a timeline');
                },
                sendingFile,
                takingForm,
            );
            world.modelReads('reports', { form: 'slides', scope: 'topic', topic: 'Lyon trip' });
            await world.when(
                () => {
                    world.mentions(chats.family, owner, 'make slides about the Lyon trip');
                },
                sendingFile,
                takingForm,
            );
        }),
    );

    scenario(
        'Keeps a report to two screens',
        playing(async (world) => {
            for (let index = 1; index <= 300; index += 1) {
                world.remembers(
                    String(chats.family.id),
                    String(index),
                    `Lyon trip, idea ${String(index)}: see sight number ${String(index)}`,
                );
            }
            world.modelReportsOn(
                ...Array.from({ length: 8 }, (_, index) => ({
                    heading: `Part ${String(index + 1)} of what we want to see in and around Lyon`,
                    details: 'We go there in the morning and stay until lunch. '.repeat(20).trim(),
                    words: 'Lyon',
                })),
            );
            world.modelReads('reports', { form: 'report', scope: 'topic', topic: 'the Lyon trip' });
            await world.when(
                () => {
                    world.mentions(chats.family, owner, 'give me a report on the Lyon trip');
                },
                sendingFile,
                stayingCompact,
            );
        }),
    );

    scenario(
        'Builds a report only from the chat it was asked in',
        playing(async (world) => {
            await world.ownerAddsBotTo(chats.family);
            world.hasDefaultPreset(wife);
            world.remembers(String(chats.private.id), '1', 'Surprise gift: a watch before Lyon', {
                from: owner,
            });
            planLyon(world);
            world.modelReads('reports', { form: 'report', scope: 'everything' });
            await world.when(
                () => {
                    world.mentions(
                        chats.family,
                        wife,
                        'give me a report on everything we are planning',
                    );
                },
                searching,
                sealedTo(chats.family),
            );
        }),
    );

    scenario(
        'Lists the sources a report was built from',
        playing(async (world) => {
            planLyon(world);
            world.modelReads('reports', { form: 'report', scope: 'topic', topic: 'the Lyon trip' });
            await world.when(() => {
                world.mentions(chats.family, owner, 'give me a report on the Lyon trip');
            }, tracingTo(chats.family));
        }),
    );

    scenario(
        'Says so when there is nothing to report',
        playing(async (world) => {
            planLyon(world);
            world.modelReads('reports', { form: 'report', scope: 'topic', topic: 'our Japan trip' });
            await world.when(
                () => {
                    world.mentions(chats.family, owner, 'give me a report on our Japan trip');
                },
                sendingFile,
                admittingNothing,
            );
        }),
    );
});
