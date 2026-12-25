import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { chats, storing } from './world/assistant-world.js';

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
