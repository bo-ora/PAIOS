import { strict as assert } from 'node:assert';

import { bindFeature, type ScenarioTest } from '../support/features.js';
import {
    askingNoModel,
    AssistantWorld,
    chats,
    closingTour,
    endingTour,
    explainingLeaving,
    explainingStep,
    failingCommand,
    lackingGroup,
    namingSetup,
    notKnowing,
    people,
    postingTourStep,
    refusingTour,
    replying,
    sayingTourOver,
    sending,
    sendingFiles,
    startingNoTour,
    stayingAtStep,
    storing,
    today,
} from './world/assistant-world.js';
import { sendingImage } from './world/report-story.js';

const { owner, wife } = people;
const { family } = chats;

const budget = 'We agreed to keep the food budget at 600 a month';
const question = 'what is our food budget?';

const foodSpending = [
    { month: 'July', spent: '12 300' },
    { month: 'August', spent: '13 850' },
];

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

bindFeature(import.meta.url, (scenario) => {
    scenario(
        'Starts from the terminal and speaks first',
        playing(async (world) => {
            await world.ownerAddsBotTo(family);
            world.assistantIsRunning();
            await world.when(
                () => world.startsTourFromTerminal(),
                postingTourStep,
                explainingStep,
                explainingLeaving,
                askingNoModel,
            );
        }),
    );

    scenario(
        'Leads the owner through every ability, one at a time',
        playing(async (world) => {
            // Late enough that the reminder of the walk does not fall due in it.
            world.timeIs(`${today} 12:00`);
            await world.ownerAddsBotTo(family);
            // The amounts that the step on charts has the owner write first.
            for (const [index, { month, spent }] of foodSpending.entries()) {
                world.remembers(String(family.id), String(index + 1), `${month} food ${spent}`);
            }
            await world.tourIsAt('silent-remembering', family);
            await world.when(
                () => {
                    world.writes(family, owner, budget);
                },
                storing,
                postingTourStep,
            );
            world.modelCites('food budget at 600');
            await world.when(
                () => {
                    world.mentions(family, owner, question);
                },
                replying,
                postingTourStep,
            );
            await world.when(
                () => {
                    world.writes(chats.private, owner, question);
                },
                replying,
                notKnowing('the food budget', '600', family),
                postingTourStep,
            );
            await world.when(
                () => {
                    world.mentions(family, owner, 'summarize today');
                },
                replying,
                postingTourStep,
            );
            world.modelReads('reminders', {
                action: 'set',
                what: 'stretch',
                in_amount: '2',
                in_unit: 'minutes',
                time_words: 'in 2 minutes',
            });
            await world.when(
                () => {
                    world.mentions(family, owner, 'remind us in 2 minutes to stretch');
                },
                replying,
                postingTourStep,
            );
            await world.when(
                () => {
                    world.sendsVoice(family, owner, 'buy rice and lentils');
                },
                storing,
                postingTourStep,
            );
            world.modelReads('reports', { form: 'chart', scope: 'topic', topic: 'food spending' });
            world.modelCharts({
                title: 'Food spending',
                xTitle: 'Month',
                yTitle: 'Food',
                points: foodSpending.map(({ month, spent }) => ({
                    label: month,
                    values: spent,
                    words: `${month} food`,
                })),
            });
            await world.when(
                () => {
                    world.mentions(family, owner, 'chart our food spending');
                },
                sendingImage,
                postingTourStep,
            );
            world.modelReads('reports', { form: 'timeline', scope: 'topic', topic: 'food budget' });
            world.modelReportsOn({
                heading: 'Food budget',
                details: '600 a month',
                words: 'food budget at 600',
                date: today,
            });
            await world.when(
                () => {
                    world.mentions(
                        family,
                        owner,
                        'make a report on our food budget as a timeline',
                    );
                },
                sendingFiles,
                closingTour,
                namingSetup,
                endingTour,
            );
        }),
    );

    scenario(
        'Waits for the owner to do what the step asks',
        playing(async (world) => {
            await world.ownerAddsBotTo(family);
            await world.tourIsAt('answers-with-sources', family);
            await world.when(
                () => {
                    world.mentions(family, wife, question);
                },
                replying,
                stayingAtStep,
            );
            await world.when(
                () => {
                    world.writes(family, owner, 'Dinner is at seven');
                },
                sending,
                stayingAtStep,
            );
        }),
    );

    scenario(
        'Skips a step and ends when the owner says so',
        playing(async (world) => {
            await world.ownerAddsBotTo(family);
            await world.tourIsAt('silent-remembering', family);
            await world.when(
                () => {
                    world.sendsCommand(family, owner, '/demo next');
                },
                postingTourStep,
                askingNoModel,
            );
            await world.when(
                () => {
                    world.sendsCommand(family, owner, '/demo stop');
                },
                replying,
                sayingTourOver,
                endingTour,
            );
            await world.when(
                () => {
                    world.writes(family, owner, budget);
                },
                storing,
                sending,
            );
        }),
    );

    scenario(
        'Continues at the same step after a restart',
        playing(async (world) => {
            await world.ownerAddsBotTo(family);
            await world.tourIsAt('answers-with-sources', family);
            await world.when(
                () => {
                    world.restarts();
                },
                sending,
                stayingAtStep,
            );
            await world.when(
                () => {
                    world.mentions(family, owner, question);
                },
                replying,
                postingTourStep,
            );
        }),
    );

    scenario(
        'Lets only the owner run the tour',
        playing(async (world) => {
            await world.ownerAddsBotTo(family);
            await world.tourIsAt('answers-with-sources', family);
            for (const command of ['/demo next', '/demo stop', '/demo']) {
                await world.when(
                    () => {
                        world.sendsCommand(family, wife, command);
                    },
                    refusingTour,
                    stayingAtStep,
                );
            }
        }),
    );

    scenario(
        'Says why it cannot start from the terminal',
        playing(async (world) => {
            world.assistantIsRunning();
            world.hasNoGroup();
            await world.when(
                () => world.startsTourFromTerminal(),
                lackingGroup,
                failingCommand,
                startingNoTour,
            );
        }),
    );
});
