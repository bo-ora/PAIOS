import * as assert from "node:assert/strict";

import type {
  InboundUpdate,
  MessagingProvider,
  Workspace,
} from "../../src/paios/telegram/messaging.js";

/** One provider with a way to put updates in and see what came out. */
export interface MessagingHarness {
  provider: MessagingProvider;
  /** Puts one text message from the owner's private chat into the queue. */
  receives: (text: string) => void;
  /** Lets somebody add the bot to a group. */
  isAddedTo: (chatId: string, actorId: string) => void;
  /** Says who is in a group besides the bot. */
  isMadeOf: (chatId: string, memberIds: string[]) => void;
  sent: () => { chatId: string; text: string }[];
  /** The files that came out. */
  files: () => {
    chatId: string;
    threadId?: string;
    name: string;
    mediaType: string;
    content?: string;
    base64?: string;
  }[];
  left: () => string[];
}

function textOf(update: InboundUpdate | undefined): string | undefined {
  return update?.kind === "text" ? update.text : undefined;
}

/** What every messaging provider must do, the fake one and the real one. */
export const messagingContract: {
  claim: string;
  check: (harness: MessagingHarness) => Promise<void>;
}[] = [
  {
    claim: "delivers an update again until it is acknowledged",
    check: async ({ provider, receives }) => {
      receives("first");
      receives("second");
      const [first, second] = await provider.poll(0);
      assert.equal(textOf(first), "first");
      assert.equal(textOf(second), "second");
      assert.equal((await provider.poll(0)).length, 2);
      assert.ok(first);
      await provider.acknowledge(first.cursor);
      const rest = await provider.poll(0);
      assert.deepEqual(rest.map(textOf), ["second"]);
    },
  },
  {
    claim: "sends a reply to the chat it names",
    check: async ({ provider, sent }) => {
      await provider.sendReply({
        workspace: { channel: "telegram", chatId: "-500" },
        text: "hello",
      });
      assert.deepEqual(sent(), [{ chatId: "-500", text: "hello" }]);
    },
  },
  {
    claim: "sends a file to the chat and thread it names",
    check: async ({ provider, files, sent }) => {
      const file = {
        name: "trip.html",
        mediaType: "text/html",
        content: "<p>Ліон & \"Lyon\"</p>\r\n--boundary",
      };
      const workspace: Workspace = { channel: "telegram", chatId: "-500" };
      await provider.sendFile({ workspace, file });
      await provider.sendFile({
        workspace: { ...workspace, threadId: "7" },
        file,
      });
      assert.deepEqual(files(), [
        { chatId: "-500", ...file },
        { chatId: "-500", threadId: "7", ...file },
      ]);
      assert.deepEqual(sent(), []);
    },
  },
  {
    claim: "sends an image to the chat and thread it names, byte for byte",
    check: async ({ provider, files, sent }) => {
      const file = {
        name: "Їжа.png",
        mediaType: "image/png",
        base64: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x00, 0xff]).toString("base64"),
      } as const;
      const workspace: Workspace = { channel: "telegram", chatId: "-500", threadId: "7" };
      await provider.sendFile({ workspace, file });
      assert.deepEqual(files(), [{ chatId: "-500", threadId: "7", ...file }]);
      assert.deepEqual(sent(), []);
    },
  },
  {
    claim: "tells who added the bot to a chat, and can leave it",
    check: async ({ provider, isAddedTo, left }) => {
      isAddedTo("-900", "999");
      const [update] = await provider.poll(0);
      assert.equal(update?.kind, "membership");
      const workspace: Workspace = { channel: "telegram", chatId: "-900" };
      assert.deepEqual(
        { change: update.change, by: update.actorId, chat: update.workspace },
        { change: "added", by: "999", chat: workspace },
      );
      assert.deepEqual(left(), []);
      await provider.leaveChat(workspace);
      assert.deepEqual(left(), ["-900"]);
    },
  },
  {
    claim: "counts the members of a chat with the bot, and tells who is one",
    check: async ({ provider, isMadeOf }) => {
      const workspace: Workspace = { channel: "telegram", chatId: "-500" };
      isMadeOf("-500", ["100", "222"]);
      assert.equal(await provider.memberCount(workspace), 3);
      assert.equal(await provider.isMember(workspace, "222"), true);
      assert.equal(await provider.isMember(workspace, "999"), false);
      isMadeOf("-500", ["100"]);
      assert.equal(await provider.memberCount(workspace), 2);
      assert.equal(await provider.isMember(workspace, "222"), false);
    },
  },
];
