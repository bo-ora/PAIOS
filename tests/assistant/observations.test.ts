import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { fakeBot } from '../paios/fake-telegram.js';
import { tourStepNamed } from '../../src/paios/tour/steps.js';
import { chats, storing, tourPostingsIn, type TourRow } from './world/assistant-world.js';

const spoken = 'buy rice and lentils';

/** What the story would be told when a voice message is stored with the text. */
function storingVoiceAs(text: string): string[] {
    const row = {
        id: 'record-1',
        chatId: String(chats.family.id),
        sourceType: 'audio',
        role: 'statement',
        text,
        authorId: null,
        authorName: null,
        sentAt: null,
        origin: 'live',
    };
    return storing({ stored: [row], activatedChats: 0, spoken });
}

test('a voice message stored with the spoken words is told as a stored transcript', () => {
    assert.deepEqual(storingVoiceAs(spoken), [
        'the transcript is stored in the memory of the family chat',
    ]);
});

for (const [name, text] of [
    ['without text', ''],
    ['with other words', 'buy rice and lemons'],
] as const) {
    test(`a voice message stored ${name} fails the story and says what was stored and said`, () => {
        assert.throws(() => storingVoiceAs(text), {
            name: 'AssertionError',
            message: `the voice message is stored as "${text}", but "${spoken}" was said`,
        });
    });
}

const familyId = String(chats.family.id);
const stepText = (name: Parameters<typeof tourStepNamed>[0]): string =>
    tourStepNamed(name).text(fakeBot.username);
const posting = JSON.stringify({ event: 'tour', outcome: 'posted', workspace: `telegram:${familyId}` });
const atSealedMemory: TourRow = { chatId: familyId, step: 3, posted: 1 };
const atAnswers: TourRow = { chatId: familyId, step: 2, posted: 1 };

test('the step that was posted in the chat of the tour may be said unasked, once', () => {
    const postings = tourPostingsIn({ tour: atSealedMemory, tourBefore: atAnswers, log: [posting] });
    const step = { chatId: familyId, text: stepText('sealed-memory') };
    assert.equal(postings.take(step), true);
    assert.equal(postings.take(step), false);
});

test('a posting that ended the tour may only be its closing message', () => {
    const ended = { tour: undefined, tourBefore: { chatId: familyId, step: 9, posted: 0 } };
    const closing = { chatId: familyId, text: stepText('closing') };
    assert.equal(tourPostingsIn({ ...ended, log: [posting] }).take(closing), true);
    assert.equal(tourPostingsIn({ ...ended, log: [] }).take(closing), false);
    assert.equal(
        tourPostingsIn({ ...ended, log: [posting] }).take({
            chatId: familyId,
            text: stepText('reports'),
        }),
        false,
    );
});

for (const [name, message, log, tour] of [
    ['other words in the chat of the tour', { chatId: familyId, text: 'By the way' }, [posting], atSealedMemory],
    ['the text of another step', { chatId: familyId, text: stepText('answers-with-sources') }, [posting], atSealedMemory],
    ['the step in another chat', { chatId: String(chats.trip.id), text: stepText('sealed-memory') }, [posting], atSealedMemory],
    ['the step when the log tells of no posting', { chatId: familyId, text: stepText('sealed-memory') }, [], atSealedMemory],
    [
        'the step when only another chat had a posting',
        { chatId: familyId, text: stepText('sealed-memory') },
        [posting.replace(familyId, String(chats.trip.id))],
        atSealedMemory,
    ],
    ['a step that is not marked as posted', { chatId: familyId, text: stepText('sealed-memory') }, [posting], { ...atSealedMemory, posted: 0 }],
    ['a file', { chatId: familyId }, [posting], atSealedMemory],
    ['anything while no tour runs or ran', { chatId: familyId, text: stepText('closing') }, [posting], undefined],
] as const) {
    test(`the tour does not excuse ${name}`, () => {
        const postings = tourPostingsIn({
            tour,
            tourBefore: tour === undefined ? undefined : atAnswers,
            log: [...log],
        });
        assert.equal(postings.take(message), false);
    });
}
