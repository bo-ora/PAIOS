import { strict as assert } from 'node:assert';

import { bindFeature } from '../support/features.js';
import {
    askingWhen,
    AssistantWorld,
    cancelling,
    chats,
    citingTheWeb,
    confirmingEvent,
    confirmingReminder,
    countingReminders,
    creatingEvent,
    delivering,
    dentist,
    failingCalendar,
    linkingWebSources,
    listingReminders,
    loggingToolFailure,
    markingDelivered,
    people,
    reportingNoEvent,
    runningCalendar,
    runningWebSearch,
    scheduling,
    sending,
    tellingDueTime,
} from './world/assistant-world.js';

const baggagePages = [
    { title: 'Baggage rules', url: 'https://regional.example/baggage' },
    { title: 'Lyon airport', url: 'https://airport.example/lyon' },
];

const hotel = 'book the hotel';
const due = '2026-12-24 18:00';

bindFeature(import.meta.url, (scenario) => {
    scenario('Searches the web and shows where the answer came from', async (spec) => {
        const world = new AssistantWorld();
        try {
            await world.ownerAddsBotTo(chats.family);
            world.webHolds(...baggagePages);
            world.modelReads('web search');
            world.modelCites('Baggage rules');
            await world.when(
                () => {
                    world.mentions(
                        chats.family,
                        people.owner,
                        'what is the baggage allowance on a regional flight to Lyon?',
                    );
                },
                runningWebSearch,
                sending,
                citingTheWeb,
                linkingWebSources,
            );
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });

    scenario('Creates a calendar event', async (spec) => {
        const world = new AssistantWorld();
        try {
            world.timeIs('2026-12-24 10:00');
            world.modelReads('calendar', dentist.form);
            await world.when(
                () => {
                    world.writes(chats.private, people.owner, dentist.words);
                },
                runningCalendar,
                creatingEvent,
                confirmingEvent,
            );
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });

    scenario('Asks before creating an event it cannot place', async (spec) => {
        const world = new AssistantWorld();
        try {
            world.modelReads('calendar', {
                action: 'add',
                title: 'dentist',
                day_words: 'sometime next month',
            });
            await world.when(
                () => {
                    world.writes(chats.private, people.owner, 'add dentist sometime next month');
                },
                creatingEvent,
                askingWhen,
            );
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });

    scenario('Sets a reminder and delivers it in the same chat', async (spec) => {
        const world = new AssistantWorld();
        try {
            world.timeIs('2026-12-24 16:00');
            world.modelReads('reminders', {
                action: 'set',
                what: hotel,
                time: '18:00',
                time_words: 'at 18:00',
            });
            await world.when(
                () => {
                    world.mentions(chats.family, people.owner, 'remind us at 18:00 to book the hotel');
                },
                scheduling,
                confirmingReminder,
            );
            await world.when(
                () => {
                    world.timeIs(due);
                },
                delivering,
                markingDelivered,
            );
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });

    scenario('Delivers a reminder that came due while the system was off', async (spec) => {
        const world = new AssistantWorld();
        try {
            await world.ownerSetReminder(chats.family, hotel, due);
            await world.stopsAt('2026-12-24 17:50');
            await world.when(
                () => {
                    world.startsAt('2026-12-24 18:20');
                },
                delivering,
                tellingDueTime,
                markingDelivered,
            );
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });

    scenario('Lists and cancels reminders', async (spec) => {
        const world = new AssistantWorld();
        try {
            await world.ownerSetReminder(chats.family, hotel, due);
            world.modelReads('reminders', { action: 'list' });
            await world.when(() => {
                world.mentions(chats.family, people.owner, 'what reminders do we have?');
            }, listingReminders);
            world.modelReads('reminders', { action: 'cancel', what: 'the hotel reminder' });
            await world.when(
                () => {
                    world.mentions(chats.family, people.owner, 'cancel the hotel reminder');
                },
                cancelling,
                countingReminders(chats.family),
            );
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });

    scenario('Reports a failed tool instead of pretending', async (spec) => {
        const world = new AssistantWorld();
        try {
            world.calendarIsUnreachable();
            world.modelReads('calendar', dentist.form);
            await world.when(
                () => {
                    world.writes(chats.private, people.owner, dentist.words);
                },
                failingCalendar,
                loggingToolFailure,
                reportingNoEvent,
                creatingEvent,
            );
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });
});
