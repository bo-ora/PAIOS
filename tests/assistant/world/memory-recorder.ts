import type {
    ChatMemory,
    ChatRecord,
    ChatScope,
} from '../../../src/paios/knowledge/chat-memory.js';

export interface MemoryCall {
    method: keyof ChatMemory;
    /** The chat the call named; undefined when it named none. */
    chat: string | undefined;
    /** The chat of each record handed back; `library` for one without a chat. */
    returned: string[];
}

function chatOf(scope: ChatScope | undefined): string | undefined {
    return scope === undefined ? undefined : `${scope.channel}:${scope.chatId}:${scope.threadId}`;
}

function chatOfRecord(record: ChatRecord | null): string {
    const message = record?.message;
    return message ? `${message.channel}:${message.chatId}:${message.threadId ?? ''}` : 'library';
}

/**
 * Notes which chat each memory call was for and which chat each returned
 * record belongs to. A refused call is noted too, with nothing returned.
 */
export function recordMemory(memory: ChatMemory, calls: MemoryCall[]): ChatMemory {
    function note<T>(
        method: keyof ChatMemory,
        scope: ChatScope,
        run: () => T,
        records: (result: T) => (ChatRecord | null)[],
    ): T {
        const call: MemoryCall = { method, chat: chatOf(scope), returned: [] };
        calls.push(call);
        const result = run();
        call.returned = records(result).map(chatOfRecord);
        return result;
    }

    return {
        save: (scope, input) =>
            note('save', scope, () => memory.save(scope, input), () => []),
        importMessages: (scope, inputs) =>
            note('importMessages', scope, () => memory.importMessages(scope, inputs), () => []),
        edit: (scope, input) =>
            note('edit', scope, () => memory.edit(scope, input), () => []),
        setRole: (scope, id, role) =>
            note('setRole', scope, () => memory.setRole(scope, id, role), () => []),
        get: (scope, id) =>
            note(
                'get',
                scope,
                () => memory.get(scope, id),
                (record) => (record === null ? [] : [record]),
            ),
        search: (scope, query) =>
            note(
                'search',
                scope,
                () => memory.search(scope, query),
                (hits) => hits.map((hit) => memory.get(scope, hit.recordId)),
            ),
        list: (scope, filter) =>
            note(
                'list',
                scope,
                () => memory.list(scope, filter),
                (items) => items.map((item) => memory.get(scope, item.id)),
            ),
        neighbours: (scope, id, count) =>
            note(
                'neighbours',
                scope,
                () => memory.neighbours(scope, id, count),
                (records) => records,
            ),
        between: (scope, period, sourceTypes) =>
            note(
                'between',
                scope,
                () => memory.between(scope, period, sourceTypes),
                (records) => records,
            ),
    };
}
