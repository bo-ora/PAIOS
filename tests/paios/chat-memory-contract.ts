import * as assert from "node:assert/strict";

import {
  ChatScope,
  MissingChatIdentityError,
  type ChatMemory,
  type ChatMessageInput,
} from "../../src/paios/knowledge/chat-memory.js";

/**
 * What every store behind `ChatMemory` must prove (ADR-0009 §1). `open` opens
 * the store under test; calling it again is a restart over the same data.
 * Each clause gets a store of its own.
 */
export interface ContractClause {
  /** Completes the sentence "the store …". */
  claim: string;
  check: (open: () => ChatMemory) => void;
}

const family = ChatScope.of({ channel: "telegram", chatId: "-500" });
const privateChat = ChatScope.of(
  { channel: "telegram", chatId: "100" },
  { ownerLibrary: true },
);
const topic = ChatScope.of({
  channel: "telegram",
  chatId: "-500",
  threadId: "7",
});

function message(
  messageId: string,
  text: string,
  extra: Partial<ChatMessageInput> = {},
): ChatMessageInput {
  return {
    messageId,
    text,
    authorId: "100",
    authorName: "Owner",
    sentAt: "2026-12-01T10:00:00.000Z",
    ...extra,
  };
}

const allTime = {
  since: "2000-01-01T00:00:00.000Z",
  until: "2100-01-01T00:00:00.000Z",
};

export const chatMemoryContract: ContractClause[] = [
  {
    claim: "saves and finds a memory within one chat",
    check: (open) => {
      const memory = open();
      const saved = memory.save(family, message("1", "The food budget is 600"));
      assert.equal(saved.status, "saved");

      const hits = memory.search(family, '"budget"');
      assert.deepEqual(hits.map((hit) => hit.recordId), [saved.record.id]);
      const found = memory.get(family, saved.record.id);
      assert.equal(found?.normalizedText, "The food budget is 600");
      assert.deepEqual(found.message, {
        channel: "telegram",
        chatId: "-500",
        messageId: "1",
        authorId: "100",
        authorName: "Owner",
        sentAt: "2026-12-01T10:00:00.000Z",
        origin: "live",
        role: "statement",
      });

      // The same message delivered twice is one memory.
      const again = memory.save(family, message("1", "The food budget is 600"));
      assert.equal(again.status, "duplicate");
      assert.equal(again.record.id, saved.record.id);

      // The same words sent twice are two messages, newest sent first.
      const later = memory.save(
        family,
        message("2", "The food budget is 600", {
          sentAt: "2026-12-02T10:00:00.000Z",
        }),
      );
      assert.equal(later.status, "saved");
      assert.deepEqual(
        memory.list(family).map((item) => item.id),
        [later.record.id, saved.record.id],
      );

      // A request is kept, but never retrieved as if it were an answer.
      memory.save(family, message("3", "what is the budget?", { role: "request" }));
      assert.equal(memory.list(family).length, 3);
      assert.equal(memory.search(family, '"budget"').length, 2);

      // The statements around a message, nearest first. The first of these two
      // was sent in the same second as the message itself.
      const sentAt = "2026-12-02T10:00:00.000Z";
      const twin = memory.save(family, message("4", "Deal", { sentAt }));
      const last = memory.save(
        family,
        message("5", "Bye", { sentAt: "2026-12-05T10:00:00.000Z" }),
      );
      const around = (id: string, count: number): string[] =>
        memory.neighbours(family, id, count).map((record) => record.id);
      assert.deepEqual(around(later.record.id, 1), [
        twin.record.id,
        saved.record.id,
      ]);
      assert.deepEqual(around(twin.record.id, 2), [
        later.record.id,
        saved.record.id,
        last.record.id,
      ]);

      // A period includes its start, excludes its end, and reads by time.
      assert.deepEqual(
        memory
          .between(family, {
            since: "2026-12-01T10:00:00.000Z",
            until: "2026-12-05T10:00:00.000Z",
          })
          .map((record) => record.id),
        [saved.record.id, later.record.id, twin.record.id],
      );

      // An export brings back what the chat holds already, under other ids.
      const rent = message("export/2", "Rent goes up", {
        sentAt: "2025-03-01T08:00:00.000Z",
      });
      const { authorId, ...unidentified } = rent;
      assert.ok(authorId !== undefined);
      const exported = [
        message("export/1", "The food budget is 600"),
        rent,
        // Another person, another time, or other words make another message.
        { ...rent, messageId: "export/3", authorId: "222" },
        { ...rent, messageId: "export/4", sentAt: "2025-03-01T08:00:01.000Z" },
        { ...rent, messageId: "export/5", text: "Rent goes down" },
        // Without an identity the name has to tell who wrote it.
        { ...unidentified, messageId: "export/6" },
        { ...unidentified, messageId: "export/7", authorName: "Guest" },
      ];
      assert.deepEqual(memory.importMessages(family, exported), {
        imported: 5,
        skipped: 2,
      });
      // The same id again is the same message, even with its text edited since.
      assert.deepEqual(
        memory.importMessages(family, [{ ...rent, text: "Rent goes up to 900" }]),
        { imported: 0, skipped: 1 },
      );
      // They match equally well, so a search may return them in any order.
      const imported = memory
        .search(family, '"up"')
        .map((hit) => {
          const record = memory.get(family, hit.recordId);
          assert.equal(record?.sourceType, "message");
          return record;
        });
      assert.deepEqual(
        imported
          .map(({ message: details }) =>
            [details?.origin, details?.role, details?.authorName].join(" "),
          )
          .sort(),
        [
          "import statement Guest",
          "import statement Owner",
          "import statement Owner",
          "import statement Owner",
        ],
      );

      // One bad message leaves nothing of its batch behind.
      assert.throws(() =>
        memory.importMessages(family, [
          message("export/8", "A unicorn"),
          message("export/9", "x", { sentAt: "never" }),
        ]),
      );
      assert.deepEqual(memory.search(family, '"unicorn"'), []);
    },
  },
  {
    claim: "finds nothing across chats",
    check: (open) => {
      const memory = open();
      const inFamily = memory.save(family, message("1", "The food budget is 600"));
      const inTopic = memory.save(topic, message("2", "The topic budget is 50"));
      // Message ids repeat between chats and must not collide.
      const inPrivate = memory.save(privateChat, message("1", "A private budget"));
      assert.equal(inPrivate.status, "saved");

      const owned = [
        { scope: family, id: inFamily.record.id },
        { scope: topic, id: inTopic.record.id },
        { scope: privateChat, id: inPrivate.record.id },
      ];
      for (const reader of owned) {
        assert.deepEqual(
          memory.search(reader.scope, '"budget"').map((hit) => hit.recordId),
          [reader.id],
        );
        assert.deepEqual(
          memory.list(reader.scope).map((item) => item.id),
          [reader.id],
        );
        assert.deepEqual(
          memory.between(reader.scope, allTime).map((record) => record.id),
          [reader.id],
        );
        for (const other of owned) {
          // Neither its own neighbours nor those of a foreign id.
          assert.deepEqual(memory.neighbours(reader.scope, other.id, 5), []);
          const read = memory.get(reader.scope, other.id);
          assert.equal(read?.id, other.id === reader.id ? reader.id : undefined);
        }
      }

      // Messages of other chats lie nearer in time, but take nobody's place.
      const later = memory.save(
        family,
        message("9", "Deal", { sentAt: "2026-12-09T10:00:00.000Z" }),
      );
      assert.deepEqual(
        memory.neighbours(family, inFamily.record.id, 1).map(({ id }) => id),
        [later.record.id],
      );

      // What one chat holds does not keep it out of another, nor show there.
      const old = [message("export/1", "The food budget is 600")];
      assert.equal(memory.importMessages(family, old).imported, 0);
      assert.equal(memory.importMessages(topic, old).imported, 1);
      assert.equal(memory.search(topic, '"food"').length, 1);
      assert.equal(memory.search(family, '"food"').length, 1);
      assert.deepEqual(memory.search(privateChat, '"food"'), []);
    },
  },
  {
    claim: "refuses a request without a chat identity",
    check: (open) => {
      const memory = open();
      memory.save(family, message("1", "The food budget is 600"));
      const forged = [
        undefined,
        null,
        {},
        // Looks like a scope, but was not made from a workspace.
        { channel: "telegram", chatId: "-500", threadId: "", ownerLibrary: true },
      ] as unknown as ChatScope[];
      for (const scope of forged) {
        assert.throws(() => memory.search(scope, '"budget"'), MissingChatIdentityError);
        assert.throws(() => memory.get(scope, "any"), MissingChatIdentityError);
        assert.throws(() => memory.list(scope), MissingChatIdentityError);
        assert.throws(
          () => memory.neighbours(scope, "any", 1),
          MissingChatIdentityError,
        );
        assert.throws(
          () => memory.between(scope, allTime),
          MissingChatIdentityError,
        );
        assert.throws(
          () => memory.setRole(scope, "any", "request"),
          MissingChatIdentityError,
        );
        assert.throws(
          () => memory.save(scope, message("9", "x")),
          MissingChatIdentityError,
        );
        assert.throws(
          () => memory.importMessages(scope, [message("9", "x")]),
          MissingChatIdentityError,
        );
      }
    },
  },
  {
    claim: "keeps memories after a restart",
    check: (open) => {
      const saved = open().save(family, message("1", "The food budget is 600"));
      const old = [message("export/1", "Rent goes up")];
      assert.equal(open().importMessages(family, old).imported, 1);
      const reopened = open();
      assert.deepEqual(reopened.importMessages(family, old), {
        imported: 0,
        skipped: 1,
      });
      assert.deepEqual(reopened.get(family, saved.record.id), saved.record);
      assert.equal(reopened.search(family, '"budget"').length, 1);
    },
  },
];
