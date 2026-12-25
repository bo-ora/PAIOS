import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

import type { FetchResponse } from "../../src/paios/http-fetch.js";
import { FakeTelegram } from "./fake-telegram.js";

export { loopbackBotApi, loopbackOllama } from "./loopback-fetch.js";

async function bodyOf(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** A server on this machine only, at a port the system picks. */
class LoopbackServer {
  readonly #server: Server;
  /** Requests that have no answer yet, by path. */
  readonly open: string[] = [];
  /** Every request, by path. */
  readonly requests: string[] = [];

  constructor(
    answer: (
      request: IncomingMessage,
      isGone: () => boolean,
    ) => Promise<{ status: number; body: unknown }>,
  ) {
    this.#server = createServer((request, response) => {
      const path = request.url ?? "/";
      this.requests.push(path);
      this.open.push(path);
      let isOver = false;
      response.on("close", () => {
        isOver = true;
        this.open.splice(this.open.indexOf(path), 1);
      });
      answer(request, () => isOver).then(
        ({ status, body }) => reply(response, status, body),
        () => reply(response, 500, {}),
      );
    });
  }

  async listen(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.#server.listen(0, "127.0.0.1", resolve);
    });
  }

  get listening(): boolean {
    return this.#server.listening;
  }

  get address(): string {
    const { port } = this.#server.address() as AddressInfo;
    return `http://127.0.0.1:${String(port)}`;
  }

  async close(): Promise<void> {
    if (this.#server.listening) {
      const closed = new Promise((resolve) => this.#server.close(resolve));
      this.#server.closeAllConnections();
      await closed;
    }
  }
}

function reply(response: ServerResponse, status: number, body: unknown): void {
  if (!response.destroyed) {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  }
}

/**
 * The Bot API of `FakeTelegram` behind a real connection. An empty `getUpdates`
 * is held for as long as it asks, as the real one does.
 */
export class LoopbackTelegram extends LoopbackServer {
  readonly telegram: FakeTelegram;

  constructor(telegram = new FakeTelegram()) {
    super(async (request, isGone) => {
      const url = new URL(request.url ?? "/", "http://loopback");
      const text = await bodyOf(request);
      const ask = (): Promise<FetchResponse> =>
        telegram.fetch(url.href, text === "" ? {} : { body: text });
      let response = await ask();
      const until =
        Date.now() + Number(url.searchParams.get("timeout") ?? 0) * 1_000;
      while (
        url.pathname.endsWith("/getUpdates") &&
        response.ok &&
        telegram.pendingCount === 0 &&
        Date.now() < until &&
        !isGone()
      ) {
        await delay(20);
        response = await ask();
      }
      return { status: response.status, body: await response.json() };
    });
    this.telegram = telegram;
  }

  /** How many long polls the bot has open. */
  get polls(): number {
    return this.open.filter((path) => path.includes("/getUpdates")).length;
  }
}

/**
 * A local model service with the models it is given, which answers what it is
 * told to. While it has no list of models, it is not running.
 */
export class LoopbackModel extends LoopbackServer {
  /** Resolves when the model may answer. */
  held: Promise<void> = Promise.resolve();

  constructor(answer: string, models: () => readonly string[] | undefined) {
    super(async (request) => {
      const present = models();
      if (present === undefined) {
        return { status: 503, body: {} };
      }
      if (request.url === "/api/tags") {
        return { status: 200, body: { models: present.map((name) => ({ name })) } };
      }
      const { format } = JSON.parse(await bodyOf(request)) as {
        format?: unknown;
      };
      await this.held;
      const content = format === undefined ? answer : "{}";
      return { status: 200, body: { message: { content } } };
    });
  }

  get answering(): number {
    return this.open.filter((path) => path === "/api/chat").length;
  }
}
