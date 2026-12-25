import { strict as assert } from 'node:assert';

import { maxProfileCharacters } from '../../src/paios/profiles/entries.js';
import { bindFeature, type ScenarioTest } from '../support/features.js';
import { AssistantWorld, chats, people, searching, storing } from './world/assistant-world.js';
import {
    changingProfiles,
    citingEntrySources,
    givingUp,
    keepingEntrySource,
    keepingNew,
    keepingToItself,
    learningNothing,
    listingProfile,
    losingTrust,
    readingProfiles,
    stayingWithin,
    supplying,
} from './world/profile-story.js';

const { owner, wife, guest } = people;
const neverAgain = 'I never want a window seat again';
const avoidance = 'avoids window seats';
const findingIt = { preference: avoidance, words: 'never want a window seat' };
const seats = 'suggest seats for our flight';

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
        'Learns a preference of a trusted person',
        playing(async (world) => {
            await world.groupHolds(chats.family, owner, wife);
            world.modelLearns(findingIt);
            await world.when(
                () => {
                    world.writesAndLeaves(chats.family, wife, neverAgain);
                },
                changingProfiles,
                keepingEntrySource,
            );
        }),
    );

    scenario(
        'Builds no profile for anyone else',
        playing(async (world) => {
            await world.groupHolds(chats.trip, owner, wife, guest);
            // The model would find it, if anybody asked.
            world.modelLearns(findingIt);
            await world.when(
                () => {
                    world.writesAndLeaves(chats.trip, guest, neverAgain);
                },
                storing,
                learningNothing,
            );
        }),
    );

    scenario(
        'Uses profiles where everyone is trusted',
        playing(async (world) => {
            await world.groupHolds(chats.family, owner, wife);
            world.profileHolds(wife, avoidance, chats.family);
            world.modelReads('ask');
            await world.when(
                () => {
                    world.mentions(chats.family, owner, seats);
                },
                readingProfiles,
                supplying(avoidance),
            );
        }),
    );

    scenario(
        'Withholds profiles when a guest is present',
        playing(async (world) => {
            await world.groupHolds(chats.trip, owner, wife, guest);
            world.profileHolds(wife, avoidance, chats.family);
            world.modelReads('ask');
            await world.when(
                () => {
                    world.mentions(chats.trip, owner, seats);
                },
                readingProfiles,
                keepingToItself(avoidance),
                searching,
            );
        }),
    );

    scenario(
        'Withholds profiles as soon as a guest joins',
        playing(async (world) => {
            await world.groupHolds(chats.family, owner, wife);
            world.profileHolds(wife, avoidance, chats.family);
            world.modelReads('ask');
            await world.when(() => {
                world.joins(chats.family, guest);
            }, losingTrust);
            await world.when(
                () => {
                    world.mentions(chats.family, owner, seats);
                },
                readingProfiles,
                keepingToItself(avoidance),
            );
        }),
    );

    scenario(
        'Keeps a profile compact',
        playing(async (world) => {
            await world.groupHolds(chats.family, owner, wife);
            const superfluous = 'sits in the aisle '.padEnd(100, 'x');
            const others = Array.from({ length: 14 }, (_, index) =>
                `preference ${String(index)} `.padEnd(100, 'x'),
            );
            for (const preference of [...others, superfluous]) {
                world.profileHolds(owner, preference, chats.family);
            }
            world.modelLearns({
                preference: 'prefers aisle seats',
                words: 'I prefer aisle seats',
            });
            world.modelDrops(superfluous);
            await world.when(
                () => {
                    world.writesAndLeaves(chats.family, owner, 'I prefer aisle seats');
                },
                stayingWithin(maxProfileCharacters, owner),
                keepingNew('prefers aisle seats'),
                givingUp(superfluous),
            );
        }),
    );

    scenario(
        'Shows a person their own profile',
        playing(async (world) => {
            await world.groupHolds(chats.family, owner, wife);
            world.profileHolds(wife, avoidance, chats.family);
            world.profileHolds(owner, 'likes strong coffee', chats.family);
            world.profileHolds(wife, 'eats no fish', chats.family);
            world.modelReads('profile', { action: 'show' });
            await world.when(
                () => {
                    world.mentions(
                        chats.family,
                        wife,
                        'what do you know about my preferences?',
                    );
                },
                listingProfile(wife, chats.family),
                citingEntrySources(chats.family),
            );
        }),
    );

    scenario(
        'Forgets a profile entry on request',
        playing(async (world) => {
            await world.groupHolds(chats.family, owner, wife);
            world.profileHolds(wife, avoidance, chats.family);
            world.profileHolds(owner, avoidance, chats.family);
            world.profileHolds(wife, 'eats no fish', chats.family);
            world.modelReads('profile', { action: 'forget', what: 'I avoid window seats' });
            await world.when(() => {
                world.mentions(chats.family, wife, 'forget that I avoid window seats');
            }, changingProfiles);
        }),
    );
});
