import { strict as assert } from 'node:assert';

import { bindFeature } from '../support/features.js';
import {
    AssistantWorld,
    briefing,
    chats,
    citingTheChat,
    confirmingBriefTime,
    havingNoOtherSection,
    loggingPartialBrief,
    people,
    sayingIn,
    sealedTo,
    searching,
    sending,
    sendingNothingTo,
    settingBriefTime,
    showing,
    today,
    yesterday,
    type Observation,
} from './world/assistant-world.js';

/** What was said in another chat is in no message, wherever it would go. */
const sealedPlans: Observation = ({ sent }) => {
    assert.ok(sent.every(({ text }) => !text.includes('bake a cake')));
    return [];
};

/** The brief came yesterday at half past seven, and the assistant ran on. */
async function sinceYesterdaysBrief(): Promise<AssistantWorld> {
    const world = new AssistantWorld();
    await world.briefCameYesterdayAt('07:30');
    return world;
}

bindFeature(import.meta.url, (scenario) => {
    scenario('Sends the brief to the private chat at the set time', async (spec) => {
        const world = new AssistantWorld();
        try {
            world.receivesEmail('Told yesterday', `${yesterday} 07:00`);
            await world.briefCameYesterdayAt('07:30');
            world.calendarHolds('Dentist', `${today} 09:30`, `${today} 10:30`);
            world.calendarHolds('Another day', '2026-12-02 09:30', '2026-12-02 10:30');
            world.receivesEmail('Trip on Friday', `${yesterday} 12:00`);
            world.receivesEmail('Lunch menu', `${today} 06:10`);
            world.remembers(
                String(chats.private.id),
                '900',
                'tomorrow: renew the car insurance',
                { from: people.owner, on: yesterday },
            );
            world.modelFindsPlans('renew the car insurance');
            await world.stopsAt(`${today} 07:29`);
            await world.when(
                () => {
                    world.timeIs(`${today} 07:30`);
                },
                briefing,
                showing('calendar', 'event', '09:30–10:30 Dentist'),
                showing('email', 'email', 'Trip on Friday', 'Lunch menu'),
                showing('plans', 'plan', 'renew the car insurance'),
                havingNoOtherSection,
            );
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });

    scenario('Sends the brief nowhere else', async (spec) => {
        const world = await sinceYesterdaysBrief();
        try {
            await world.ownerAddsBotTo(chats.family);
            await world.botHasSpokenIn(chats.family);
            world.remembers(String(chats.family.id), '900', 'tomorrow: bake a cake', {
                from: people.owner,
                on: yesterday,
            });
            world.modelFindsPlans('bake a cake');
            await world.when(
                () => {
                    world.timeIs(`${today} 07:30`);
                },
                briefing,
                sendingNothingTo(chats.family),
                sealedPlans,
            );
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });

    scenario('Says when a section is empty', async (spec) => {
        const world = await sinceYesterdaysBrief();
        try {
            await world.when(
                () => {
                    world.timeIs(`${today} 07:30`);
                },
                briefing,
                sayingIn('calendar'),
                sayingIn('email'),
            );
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });

    scenario('Sends a partial brief when one source fails', async (spec) => {
        const world = await sinceYesterdaysBrief();
        try {
            world.emailIsUnreachable();
            world.calendarHolds('Dentist', `${today} 09:30`, `${today} 10:30`);
            await world.when(
                () => {
                    world.timeIs(`${today} 07:30`);
                },
                briefing,
                showing('calendar', 'event', '09:30–10:30 Dentist'),
                sayingIn('email'),
                loggingPartialBrief,
            );
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });

    scenario('Sends a missed brief once after a late start', async (spec) => {
        const world = await sinceYesterdaysBrief();
        try {
            await world.stopsAt(`${today} 07:00`);
            await world.when(() => {
                world.startsAt(`${today} 08:10`);
            }, briefing);
            await world.when(() => {
                world.startsAt(`${today} 08:30`);
            }, briefing);
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });

    scenario('Lets the owner change the brief time', async (spec) => {
        const world = await sinceYesterdaysBrief();
        try {
            await world.stopsAt(`${today} 05:00`);
            world.modelReads('brief', { action: 'set', time: '06:45', time_words: 'at 06:45' });
            await world.when(
                () => {
                    world.writes(chats.private, people.owner, 'send me the brief at 06:45');
                },
                settingBriefTime,
                confirmingBriefTime,
            );
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
            // It holds after a restart, and the old time does not.
            world.restarts();
            await world.stopsAt(`${today} 06:44`);
            await world.when(() => {
                world.startsAt(`${today} 06:45`);
            }, briefing);
            await world.stopsAt(`${today} 07:30`);
        } finally {
            world.close();
        }
    });

    scenario('Summarizes a chat on request', async (spec) => {
        const world = new AssistantWorld();
        try {
            await world.ownerAddsBotTo(chats.family);
            const family = String(chats.family.id);
            world.remembers(family, '1', 'school starts at nine', { from: people.wife });
            world.remembers(family, '2', 'we are out of milk', { from: people.owner });
            world.remembers(family, '3', 'grandma calls tonight', { from: people.wife });
            world.remembers(String(chats.private.id), '1', 'a gift for the wife');
            await world.when(
                () => {
                    world.mentions(chats.family, people.wife, 'summarize today');
                },
                searching,
                sealedTo(chats.family),
                sending,
                citingTheChat,
            );
            assert.deepEqual(world.steps.byStep(), spec.outcomes());
        } finally {
            world.close();
        }
    });
});
