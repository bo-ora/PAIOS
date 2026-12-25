/**
 * Fakes for the Telegram, model, and transcription boundaries. They live
 * outside the test files so that the story world can use them: importing a
 * test file would run its tests.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { FetchLike } from "../../src/paios/http-fetch.js";
import {
  processAudioRecord,
  type AudioProcessingOptions,
} from "../../src/paios/knowledge/audio-processing.js";
import type { Transcription } from "../../src/paios/knowledge/transcription.js";
import type {
  AnswerSynthesisProvider,
  ConverseRequest,
  ConverseResult,
  StructureRequest,
  SummarizeRequest,
  SummarizeResult,
  SynthesisRequest,
  SynthesisResult,
} from "../../src/paios/synthesis/provider.js";
import { matchesSchema, type ObjectSchema } from "../../src/paios/synthesis/schema.js";
import { DeliveryError } from "../../src/paios/telegram/messaging.js";
import type {
  CursorStore,
  InboundMessage,
  InboundUpdate,
  MessagingProvider,
  OutboundFile,
  OutboundReply,
  Workspace,
} from "../../src/paios/telegram/messaging.js";

/** Reads a request as the form of the words suggests. */
export function readByQuestionMark(text: string): unknown {
  return { request: text.trimEnd().endsWith("?") ? "ask" : "remember" };
}

/**
 * A synthesis provider that records calls and echoes a fixed answer. `reads`
 * is what its model returns as structured output for a text and a schema.
 */
export function fakeSynthesis(
  answer: string,
  reads: (text: string, schema: ObjectSchema) => unknown = readByQuestionMark,
): {
  provider: AnswerSynthesisProvider;
  requests: SynthesisRequest[];
  converseCalls: ConverseRequest[];
  structureCalls: StructureRequest[];
} {
  const requests: SynthesisRequest[] = [];
  const converseCalls: ConverseRequest[] = [];
  const structureCalls: StructureRequest[] = [];
  const provider: AnswerSynthesisProvider = {
    async structure(request: StructureRequest): Promise<unknown> {
      structureCalls.push(request);
      // Later than the call itself, as with a real model.
      const value = await Promise.resolve(request.text).then((text) =>
        reads(text, request.schema),
      );
      if (!matchesSchema(value, request.schema)) {
        throw new Error("The model's output does not fit the schema.");
      }
      return value;
    },
    synthesize(request: SynthesisRequest): Promise<SynthesisResult> {
      requests.push(request);
      const citedRecordIds = request.records.map((r) => r.recordId);
      return Promise.resolve({
        outcome: "answered",
        answer,
        citedRecordIds,
      });
    },
    summarize(request: SummarizeRequest): Promise<SummarizeResult> {
      return Promise.resolve({
        summary: `summary of ${request.records.length} record(s)`,
        recordIds: request.records.map((r) => r.recordId),
      });
    },
    converse(request: ConverseRequest): Promise<ConverseResult> {
      converseCalls.push(request);
      return Promise.resolve({ reply: "open conversational reply" });
    },
  };
  return { provider, requests, converseCalls, structureCalls };
}

/** The body of a request that carries text and no file. */
export function textBody(init: Parameters<FetchLike>[1]): string {
  const body = init?.body ?? "{}";
  if (typeof body !== "string") {
    throw new Error("The request carries a form, not text.");
  }
  return body;
}

export function jsonResponse(
  body: unknown,
  init: { ok?: boolean; status?: number; bytes?: Uint8Array } = {},
): Awaited<ReturnType<FetchLike>> {
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    json: () => Promise.resolve(body),
    arrayBuffer: () =>
      // A copy: a Buffer's own `buffer` is the pool it shares with others.
      Promise.resolve(Uint8Array.from(init.bytes ?? []).buffer),
  };
}

export function scriptedFetch(
  routes: { match: string; respond: () => Awaited<ReturnType<FetchLike>> }[],
): { fetch: FetchLike; calls: string[] } {
  const calls: string[] = [];
  const fetch: FetchLike = (url) => {
    calls.push(url);
    for (const route of routes) {
      if (url.includes(route.match)) {
        return Promise.resolve(route.respond());
      }
    }
    return Promise.resolve(jsonResponse({ ok: false }, { ok: false }));
  };
  return { fetch, calls };
}

export function memoryCursorStore(initial: string | null = null): CursorStore {
  let value = initial;
  return {
    read: () => value,
    write: (cursor) => {
      value = cursor;
    },
  };
}

export function textUpdate(updateId: number, chatId: number, text: string): unknown {
  return {
    update_id: updateId,
    message: {
      message_id: updateId * 10,
      chat: { id: chatId, type: "private" },
      from: { id: chatId },
      date: 1750000000,
      text,
    },
  };
}

export function callbackUpdate(
  updateId: number,
  chatId: number,
  data: string,
): unknown {
  return {
    update_id: updateId,
    callback_query: {
      id: `cb-${updateId}`,
      from: { id: chatId },
      message: {
        message_id: updateId * 10,
        chat: { id: chatId, type: "private" },
        date: 1750000000,
      },
      data,
    },
  };
}

export function wavBytes(): Uint8Array {
  const bytes = Buffer.alloc(44);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(36, 4);
  bytes.write("WAVE", 8);
  bytes.write("fmt ", 12);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16_000, 24);
  bytes.writeUInt32LE(32_000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(0, 40);
  return bytes;
}

export function canonicalWav(): Buffer {
  const bytes = Buffer.from(wavBytes());
  bytes.writeUInt16LE(1, 20);
  return bytes;
}

/** A chat of which the service tells nothing. */
export const unknownMembers: Pick<MessagingProvider, "memberCount" | "isMember"> = {
  memberCount: () => Promise.reject(new Error("no such chat")),
  isMember: () => Promise.reject(new Error("no such chat")),
};

/** A messaging provider stub whose download returns fixed bytes. */
export function downloadProvider(bytes: Uint8Array): MessagingProvider {
  return {
    maxReplyLength: 4_096,
    poll: () => Promise.resolve([]),
    sendReply: () => Promise.resolve(),
    sendFile: () => Promise.resolve(),
    downloadAttachment: () => Promise.resolve(bytes),
    acknowledge: () => Promise.resolve(),
    leaveChat: () => Promise.resolve(),
    ...unknownMembers,
  };
}

/** Build AudioProcessingOptions backed by deterministic fake subprocesses. */
export function fakeAudioOptions(root: string, transcript: string): AudioProcessingOptions {
  const temporaryRoot = join(root, "temporary");
  const modelPath = join(root, "model.bin");
  writeFileSync(modelPath, "model fixture");
  return {
    normalizer: {
      ffmpegCommand: "ffmpeg",
      temporaryRoot,
      runProcess: (_command, args) => {
        writeFileSync(args[16] ?? "", canonicalWav());
        return { status: 0, stderr: "" };
      },
    },
    transcriber: {
      whisperCommand: "whisper-cli",
      whisperVersion: "fake 1.0",
      modelPath,
      temporaryRoot,
      runProcess: (_command, args) => {
        writeFileSync(`${args[8]}.txt`, transcript);
        return { status: 0, stderr: "" };
      },
    },
  };
}

/** Transcribes in this thread, where the fake subprocesses can be reached. */
export function inlineTranscription(
  dataRoot: string,
  options: AudioProcessingOptions,
): Transcription {
  return {
    run: async (recordId) => {
      await Promise.resolve();
      return processAudioRecord(dataRoot, recordId, options);
    },
  };
}

export function inboundFor(
  kind: InboundMessage["kind"],
  extra: Partial<InboundMessage>,
): InboundMessage {
  return {
    provider: "telegram",
    messageId: "55",
    workspace: { channel: "telegram", chatId: "100" },
    chatType: "private",
    addressed: true,
    senderId: "100",
    kind,
    timestamp: "2026-06-23T00:00:00.000Z",
    cursor: "55",
    ...extra,
  };
}

/** Stateful fake provider: messages stay pending until acknowledged. */
export class FakeAssistantProvider implements MessagingProvider {
  readonly maxReplyLength = 4_096;
  botId?: string;
  private pending: InboundUpdate[];
  readonly sent: OutboundReply[] = [];
  readonly files: OutboundFile[] = [];
  readonly acked: string[] = [];
  readonly left: string[] = [];
  /** Who is in a chat besides the bot, by chat id. */
  readonly members = new Map<string, string[]>();
  ackShouldThrow = false;
  private readonly bytes: Uint8Array;
  downloadShouldThrow = false;

  constructor(messages: InboundUpdate[], bytes: Uint8Array = new Uint8Array()) {
    this.pending = [...messages];
    this.bytes = bytes;
  }

  receive(update: InboundUpdate): void {
    this.pending.push(update);
  }

  leaveChat(workspace: Workspace): Promise<void> {
    this.left.push(workspace.chatId);
    return Promise.resolve();
  }

  memberCount({ chatId }: Workspace): Promise<number> {
    const members = this.members.get(chatId);
    return members === undefined
      ? Promise.reject(new Error("no such chat"))
      : Promise.resolve(members.length + 1);
  }

  isMember({ chatId }: Workspace, userId: string): Promise<boolean> {
    return Promise.resolve(this.members.get(chatId)?.includes(userId) === true);
  }

  poll(): Promise<InboundUpdate[]> {
    return Promise.resolve([...this.pending]);
  }

  sendReply(reply: OutboundReply): Promise<void> {
    this.sent.push(reply);
    return Promise.resolve();
  }

  sendFile(file: OutboundFile): Promise<void> {
    this.files.push(file);
    return Promise.resolve();
  }

  downloadAttachment(): Promise<Uint8Array> {
    if (this.downloadShouldThrow) {
      return Promise.reject(
        new DeliveryError("the file is refused", { retryable: false }),
      );
    }
    return Promise.resolve(this.bytes);
  }

  acknowledge(cursor: string): Promise<void> {
    if (this.ackShouldThrow) {
      return Promise.reject(new Error("crash before ack persisted"));
    }
    this.pending = this.pending.filter((message) => message.cursor !== cursor);
    this.acked.push(cursor);
    return Promise.resolve();
  }
}
