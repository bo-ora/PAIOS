import {
    Grant,
    type Capability,
    type People,
    type Person,
} from '../../../src/paios/people/people.js';

export interface Decision {
    /** Who the code took the speaker for. */
    person: Person;
    capability: Capability;
    granted: boolean;
}

/** Notes every permission decision; it decides nothing itself. */
export function recordPeople(people: People, decisions: Decision[]): People {
    return {
        owner: () => people.owner(),
        trusted: () => people.trusted(),
        identify: (userId) => people.identify(userId),
        named: (alias) => people.named(alias),
        meet: (userId) => people.meet(userId),
        capabilitiesOf: (person) => people.capabilitiesOf(person),
        authorize(person, capability) {
            const decision = people.authorize(person, capability);
            decisions.push({
                person: decision.person,
                capability,
                granted: decision instanceof Grant,
            });
            return decision;
        },
        change: (grant, person, change) => people.change(grant, person, change),
    };
}
