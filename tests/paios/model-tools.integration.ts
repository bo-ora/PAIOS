import * as assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { test } from "node:test";
import { gunzipSync, zstdDecompressSync } from "node:zlib";

import { createClaudeCode } from "../../src/paios/synthesis/claude-code.js";
import { createClaudeProvider } from "../../src/paios/synthesis/claude-provider.js";
import { createCodexProvider } from "../../src/paios/synthesis/codex-provider.js";
import { ModelError, ModelLimitError } from "../../src/paios/synthesis/model-error.js";
import type { ConverseRequest } from "../../src/paios/synthesis/provider.js";
import { runModel, type ModelRunner } from "../../src/paios/synthesis/subprocess.js";
import { createClaudeWebSearch } from "../../src/paios/web/claude-web-search.js";
import { loopbackOf } from "./model-fakes.js";

/**
 * The adapters with the installed `claude` and `codex` of this machine. No
 * model service is called and no sign-in is used: both programs get a made-up
 * sign-in, an empty home, and a server of this test in place of the vendor;
 * a proxy that does not exist stops everything else. Run it after an update
 * of either program: `npm run test:model-integration`.
 */

const saying = (message: string): ConverseRequest => ({ message, context: [] });
const hello = saying("Hello");
const environment = { PATH: process.env.PATH };
const nowhere = "http://127.0.0.1:9";
const isolated = {
  HTTP_PROXY: nowhere,
  HTTPS_PROXY: nowhere,
  ALL_PROXY: nowhere,
  NO_PROXY: "127.0.0.1",
};

type Vendor = "answers" | "search" | "limit";

function stream(events: ({ type: string } & Record<string, unknown>)[]): string {
  return events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
}

const answers: Record<string, string> = {
  "/v1/messages": stream([
    {
      type: "message_start",
      message: {
        id: "x",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-5-6",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "HELLO" } },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ]),
  "/v1/responses": stream([
    { type: "response.created", response: { id: "r1" } },
    {
      type: "response.output_item.done",
      output_index: 0,
      item: {
        type: "message",
        id: "m1",
        role: "assistant",
        content: [{ type: "output_text", text: "HELLO", annotations: [] }],
      },
    },
    {
      type: "response.completed",
      response: { id: "r1", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
    },
  ]),
};

/** What a model says in one answer: words, or a block with what it holds. */
function said(stopReason: string, ...blocks: Record<string, unknown>[]): string {
  return stream([
    {
      type: "message_start",
      message: {
        id: "x",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-5-6",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    },
    ...blocks.flatMap((block, index) => {
      const { text, input } = block;
      return [
        {
          type: "content_block_start",
          index,
          content_block:
            text !== undefined
              ? { ...block, text: "" }
              : input !== undefined
                ? { ...block, input: {} }
                : block,
        },
        ...(text === undefined && input === undefined
          ? []
          : [
              {
                type: "content_block_delta",
                index,
                delta:
                  text !== undefined
                    ? { type: "text_delta", text }
                    : { type: "input_json_delta", partial_json: JSON.stringify(input) },
              },
            ]),
        { type: "content_block_stop", index },
      ];
    }),
    {
      type: "message_delta",
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ]);
}

const foundPage = { title: "Baggage rules", url: "https://air.example/bags" };

/**
 * The model asks for its tool, the tool has the service search, and the model
 * writes what it read.
 */
function answerSearching(body: string): string {
  const { tools = [], messages } = JSON.parse(body) as {
    tools?: { type?: string }[];
    messages: unknown;
  };
  if (tools.some(({ type }) => type?.startsWith("web_search") === true)) {
    return said(
      "end_turn",
      { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "bags" } },
      {
        type: "web_search_tool_result",
        tool_use_id: "srvtoolu_1",
        content: [
          { type: "web_search_result", ...foundPage, encrypted_content: "x", page_age: null },
        ],
      },
      { type: "text", text: "23 kg" },
    );
  }
  return JSON.stringify(messages).includes("tool_result")
    ? said("end_turn", { type: "text", text: `23 kg (${foundPage.url})` })
    : said("tool_use", {
        type: "tool_use",
        id: "toolu_1",
        name: "WebSearch",
        input: { query: "bags" },
      });
}

/** Plays both vendors on this machine and keeps what it was sent. */
async function withVendor(
  vendor: Vendor,
  use: (setup: {
    origin: string;
    home: string;
    received: string[];
    resetsAt: number;
  }) => Promise<void>,
): Promise<void> {
  const received: string[] = [];
  const resetsAt = Math.floor(Date.now() / 1_000) + 7_200;
  const server = createServer((request, response) => {
    void (async () => {
      const body = await buffer(request);
      const encoding = request.headers["content-encoding"];
      const text = (
        encoding === "zstd"
          ? zstdDecompressSync(body)
          : encoding === "gzip"
            ? gunzipSync(body)
            : body
      ).toString("utf8");
      const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      const answer = answers[path];
      if (request.headers.upgrade !== undefined || answer === undefined) {
        response.writeHead(request.headers.upgrade === undefined ? 404 : 426);
        response.end("{}");
        return;
      }
      if (request.method === "POST") {
        received.push(text);
      }
      if (vendor !== "limit") {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(vendor === "search" ? answerSearching(text) : answer);
        return;
      }
      response.writeHead(429, {
        "content-type": "application/json",
        "anthropic-ratelimit-unified-status": "rejected",
        "anthropic-ratelimit-unified-reset": String(resetsAt),
        "anthropic-ratelimit-unified-representative-claim": "five_hour",
        "anthropic-ratelimit-unified-5h-status": "rejected",
        "anthropic-ratelimit-unified-5h-utilization": "1",
        "anthropic-ratelimit-unified-5h-reset": String(resetsAt),
      });
      response.end(
        JSON.stringify({
          type: "error",
          error: {
            type: path === "/v1/messages" ? "rate_limit_error" : "usage_limit_reached",
            message: "The usage limit has been reached",
            plan_type: "plus",
            resets_at: resetsAt,
          },
        }),
      );
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const home = mkdtempSync(join(tmpdir(), "paios-model-home-"));
  try {
    const { port } = server.address() as AddressInfo;
    await use({ origin: `http://127.0.0.1:${port}`, home, received, resetsAt });
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
}

function claudeAt(origin: string, home: string): ModelRunner {
  return (run) =>
    runModel({
      ...run,
      env: {
        ...run.env,
        ...isolated,
        HOME: home,
        CLAUDE_CONFIG_DIR: home,
        CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-made-up",
        ANTHROPIC_BASE_URL: origin,
      },
    });
}

/** The adapter's own check runs as it is; the answering run is redirected. */
function codexAt(origin: string, home: string): ModelRunner {
  mkdirSync(home, { recursive: true });
  return (run) => {
    if (loopbackOf(run) !== undefined) {
      // The made-up sign-in of the check serves the redirected run as well.
      const signIn = readFileSync(join(run.env.CODEX_HOME ?? "", "auth.json"));
      writeFileSync(join(home, "auth.json"), signIn, { mode: 0o600 });
      return runModel(run);
    }
    const env = { ...run.env, ...isolated, HOME: home, CODEX_HOME: home };
    if (run.args.includes("--version")) {
      return runModel({ ...run, env });
    }
    assert.equal(run.args.at(-1), "-");
    return runModel({
      ...run,
      env,
      args: [
        ...run.args.slice(0, -1),
        "-c",
        `openai_base_url="${origin}/v1"`,
        "-c",
        `chatgpt_base_url="${origin}/backend-api"`,
        "-",
      ],
    });
  };
}

test("Claude Code answers without a tool and without opening a named file", () =>
  withVendor("answers", async ({ origin, home, received }) => {
    const file = join(home, "private.txt");
    writeFileSync(file, "CONTENT-OF-A-FILE");
    const provider = createClaudeProvider({
      model: "sonnet",
      claude: createClaudeCode({ environment, run: claudeAt(origin, home) }),
    });
    const { reply } = await provider.converse(saying(`Read @${file} please`));
    assert.equal(reply, "HELLO");
    assert.ok(received.length > 0);
    for (const request of received) {
      assert.doesNotMatch(request, /CONTENT-OF-A-FILE/);
      assert.deepEqual((JSON.parse(request) as { tools?: unknown[] }).tools ?? [], []);
    }
  }));

test("Claude Code searches with its search tool alone and reports the pages", () =>
  withVendor("search", async ({ origin, home, received }) => {
    const file = join(home, "private.txt");
    writeFileSync(file, "CONTENT-OF-A-FILE");
    const web = createClaudeWebSearch({
      model: "sonnet",
      claude: createClaudeCode({ environment, run: claudeAt(origin, home) }),
    });
    assert.deepEqual(await web.search(`What of @${file} may I take?`), {
      text: `23 kg (${foundPage.url})`,
      pages: [foundPage],
    });
    assert.equal(received.length, 3);
    for (const request of received) {
      assert.doesNotMatch(request, /CONTENT-OF-A-FILE/);
      const { tools = [] } = JSON.parse(request) as { tools?: { name: string }[] };
      assert.ok(
        tools.every(({ name }) => name === "WebSearch" || name === "web_search"),
        JSON.stringify(tools.map(({ name }) => name)),
      );
    }
  }));

test("Claude Code's limit is told with its reset time", () =>
  withVendor("limit", async ({ origin, home, resetsAt }) => {
    const provider = createClaudeProvider({
      model: "sonnet",
      claude: createClaudeCode({ environment, run: claudeAt(origin, home) }),
    });
    await assert.rejects(provider.converse(hello), (error: unknown) => {
      assert.ok(error instanceof ModelLimitError);
      assert.equal(error.resetsAt?.getTime(), resetsAt * 1_000);
      return true;
    });
  }));

test("Codex passes its check and answers without opening a named skill", () =>
  withVendor("answers", async ({ origin, home, received }) => {
    const skill = join(home, "skills", "private");
    mkdirSync(skill, { recursive: true });
    writeFileSync(
      join(skill, "SKILL.md"),
      "---\nname: private\ndescription: A skill.\n---\nCONTENT-OF-A-FILE\n",
    );
    const provider = createCodexProvider({
      model: "gpt-5.5",
      environment,
      run: codexAt(origin, home),
    });
    const { reply } = await provider.converse(saying("Use $private please"));
    assert.equal(reply, "HELLO");
    assert.ok(received.length > 0);
    assert.ok(received.every((request) => !request.includes("CONTENT-OF-A-FILE")));
  }));

test("Codex is not used with a model that gets tools PAIOS cannot turn off", () =>
  withVendor("answers", async ({ origin, home, received }) => {
    const provider = createCodexProvider({
      model: "gpt-5.6-sol",
      environment,
      run: codexAt(origin, home),
    });
    await assert.rejects(provider.converse(hello), (error: unknown) => {
      assert.ok(error instanceof ModelError);
      assert.match(error.message, /cannot turn off/);
      return true;
    });
    assert.deepEqual(received, []);
  }));

test("Codex's limit is told with its reset time", () =>
  withVendor("limit", async ({ origin, home, resetsAt }) => {
    const provider = createCodexProvider({
      model: "gpt-5.5",
      environment,
      run: codexAt(origin, home),
    });
    await assert.rejects(provider.converse(hello), (error: unknown) => {
      assert.ok(error instanceof ModelLimitError);
      // Codex tells the time to the minute.
      const minute = Math.floor(resetsAt / 60) * 60_000;
      assert.equal(error.resetsAt?.getTime(), minute);
      return true;
    });
  }));
