import { strict as assert } from 'node:assert';

import type { ProfileStore } from '../../../src/paios/profiles/entries.js';
import type { FakeChat, FakeSender } from '../../paios/fake-telegram.js';
import { chatName, personName, type Happened, type Observation } from './assistant-world.js';

/** A profile entry in the store, read past the code under test. */
export interface ProfileRow {
    id: string;
    personId: string;
    recordId: string;
    text: string;
}

/** Whose profile was read, for which chat. */
export interface ProfileRead {
    personId: string;
    chatId: string;
}

/** Notes whose profile is read; everything else goes straight to the store. */
export function recordProfiles(profiles: ProfileStore, reads: ProfileRead[]): ProfileStore {
    return {
        ...profiles,
        read(personId, place) {
            reads.push({ personId, chatId: place.chatId });
            return profiles.read(personId, place);
        },
    };
}

/** The entries of one list that the other does not have. */
function missingFrom(others: ProfileRow[], rows: ProfileRow[]): ProfileRow[] {
    return rows.filter(({ id }) => !others.some((other) => other.id === id));
}

const gained = ({ profiles, profilesBefore }: Happened): ProfileRow[] =>
    missingFrom(profilesBefore, profiles);

const sizeOf = (rows: ProfileRow[]): number =>
    rows.reduce((sum, { text }) => sum + text.length, 0);

const of = (rows: ProfileRow[], person: FakeSender): ProfileRow[] =>
    rows.filter(({ personId }) => personId === String(person.id));

export const changingProfiles: Observation = (happened) => {
    const line = (verb: string) => (row: ProfileRow) =>
        `the ${personName(row.personId)}'s profile ${verb}: ${row.text}`;
    return [
        ...gained(happened).map(line('gains')),
        ...missingFrom(happened.profiles, happened.profilesBefore).map(line('loses')),
    ];
};

/** Each new entry points at the message of its person that was just stored. */
export const keepingEntrySource: Observation = (happened) => {
    const entries = gained(happened);
    const isSourced = entries.every(({ recordId, personId }) =>
        happened.stored.some(
            ({ id, authorId, role }) =>
                id === recordId && authorId === personId && role === 'statement',
        ),
    );
    return entries.length > 0 && isSourced ? ['the profile entry keeps its source message'] : [];
};

/** The profiles are as before, and no model was given the words to learn from. */
export const learningNothing: Observation = ({ profiles, profilesBefore, asks, stored }) => {
    assert.ok(asks.every(({ input }) => stored.every(({ text }) => !input.includes(text))));
    assert.deepEqual(profiles, profilesBefore);
    return ['no profile is created or updated'];
};

export const readingProfiles: Observation = ({ profileReads }) =>
    profileReads.length === 0
        ? ['no profile is read']
        : [...new Set(profileReads.map(({ personId }) => personId))].map(
              (personId) => `the ${personName(personId)}'s profile is read`,
          );

/** Checks that the model which wrote the answer was given the preference. */
export function supplying(preference: string): Observation {
    return ({ asks }) => {
        assert.ok(asks.at(-1)?.input.includes(preference), 'the answer knows of no preference');
        return [];
    };
}

/** Checks that no model was given the preference, and that no reply tells it. */
export function keepingToItself(preference: string): Observation {
    return ({ asks, sent }) => {
        assert.ok(sent.length > 0);
        assert.ok(asks.every(({ input }) => !input.includes(preference)));
        assert.ok(sent.every(({ text }) => !text.includes(preference)));
        return [];
    };
}

/** Chats in which profiles could be used before, and cannot be now. */
export const losingTrust: Observation = ({ trustedChats, trustedChatsBefore }) =>
    trustedChatsBefore
        .filter((id) => !trustedChats.includes(id))
        .map((id) => `${chatName(id)} is no longer a trusted chat`);

export function stayingWithin(limit: number, person: FakeSender): Observation {
    return ({ profiles, profilesBefore }) => {
        assert.equal(sizeOf(of(profilesBefore, person)), limit);
        return sizeOf(of(profiles, person)) <= limit
            ? [`the ${personName(String(person.id))}'s profile stays within its size limit`]
            : [];
    };
}

export function keepingNew(preference: string): Observation {
    return (happened) =>
        gained(happened).map(({ text }) => text).join() === preference
            ? ['the new preference is kept']
            : [];
}

/** Checks that only these entries made room. */
export function givingUp(...expected: string[]): Observation {
    return ({ profiles, profilesBefore }) => {
        const lost = missingFrom(profiles, profilesBefore).map(({ text }) => text);
        assert.deepEqual(lost, expected);
        return [];
    };
}

/** The entries in the reply to this chat, each with the lines up to the next. */
function listedIn({ sent }: Happened, chat: FakeChat): string[] {
    const [reply, ...others] = sent;
    assert.equal(others.length, 0);
    assert.equal(reply?.chatId, String(chat.id));
    return reply.text.split(/^(?=\d+\. )/m).slice(1);
}

/** The reply holds all of this person's entries and nothing of anybody else. */
export function listingProfile(person: FakeSender, chat: FakeChat): Observation {
    return (happened) => {
        const listed = listedIn(happened, chat).map(
            (entry) => /^\d+\. (.*)$/m.exec(entry)?.[1] ?? '',
        );
        const own = of(happened.profiles, person).map(({ text }) => text);
        return own.length > 0 && listed.join('\n') === own.join('\n')
            ? [`the reply lists the ${personName(String(person.id))}'s profile entries`]
            : [];
    };
}

/** Every listed entry points at the very message it was learned from. */
export function citingEntrySources(chat: FakeChat): Observation {
    return (happened) => {
        const listed = listedIn(happened, chat);
        const isCited = listed.every((entry) =>
            happened.profiles.some(
                ({ text, recordId }) =>
                    entry.includes(text) && entry.includes(`/show ${recordId}`),
            ),
        );
        return listed.length > 0 && isCited ? ['every entry cites its source message'] : [];
    };
}
