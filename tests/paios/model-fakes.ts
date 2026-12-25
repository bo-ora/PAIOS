/** Scripted model runtimes behind the fetch and subprocess boundaries. */
import type { FetchLike } from "../../src/paios/http-fetch.js";
import { createClaudeCode } from "../../src/paios/synthesis/claude-code.js";
import { createClaudeProvider } from "../../src/paios/synthesis/claude-provider.js";
import type { ModelQuestion } from "../../src/paios/synthesis/operations.js";
import { createCodexProvider } from "../../src/paios/synthesis/codex-provider.js";
import { createOllamaProvider } from "../../src/paios/synthesis/ollama-provider.js";
import type { AnswerSynthesisProvider } from "../../src/paios/synthesis/provider.js";
import type { MainModel, Models } from "../../src/paios/synthesis/select.js";
import type {
  ModelRun,
  ModelRunner,
  ModelRunResult,
} from "../../src/paios/synthesis/subprocess.js";
import type { OpenWithModel } from "./structured-output-contract.js";
import { jsonResponse, textBody } from "./telegram-fakes.js";

/** What the model writes for a question; an error stands for a failed run. */
export type Answering = (question: ModelQuestion) => string | Error;

export function jsonLines(status: number, ...events: unknown[]): ModelRunResult {
  return {
    status,
    stdout: events.map((event) => `${JSON.stringify(event)}\n`).join(""),
  };
}

export const claudeInit = { type: "system", subtype: "init", tools: [], mcp_servers: [] };

/** As Claude Code 2.1 reports the state of the subscription. */
export function claudeRateLimit(info: Record<string, unknown> = {}): unknown {
  return {
    type: "rate_limit_event",
    rate_limit_info: { status: "allowed", isUsingOverage: false, ...info },
  };
}

export function claudeResult(result: string, extra: Record<string, unknown> = {}): unknown {
  return {
    type: "result",
    subtype: "success",
    is_error: false,
    result,
    usage: { fallback_credit: null },
    ...extra,
  };
}

/** Exits as Claude Code does when the subscription is used up. */
export function claudeLimitReached(resetsAt?: number): ModelRunResult {
  return jsonLines(
    1,
    claudeInit,
    ...(resetsAt === undefined
      ? []
      : [claudeRateLimit({ status: "rejected", resetsAt, rateLimitType: "five_hour" })]),
    claudeResult("You've hit your 5-hour limit · resets 10:38pm (Europe/Kyiv)", {
      is_error: true,
      terminal_reason: "api_error",
    }),
  );
}

export function readQuestion(run: ModelRun): ModelQuestion {
  return JSON.parse(run.input) as ModelQuestion;
}

export function scriptedClaude(answer: Answering): ModelRunner {
  return (run) => {
    const written = answer(readQuestion(run));
    return Promise.resolve(
      written instanceof Error
        ? jsonLines(
            1,
            claudeInit,
            claudeResult("API Error: 500", { is_error: true, api_error_status: 500 }),
          )
        : jsonLines(0, claudeInit, claudeRateLimit(), claudeResult(written)),
    );
  };
}

export interface FoundPage {
  title: string;
  url: string;
}

/** What the search tool finds and what Claude Code writes about it. */
export interface FoundOnTheWeb {
  pages: FoundPage[];
  /** By default it names the address of every page. */
  text?: string;
}

export const claudeSearchInit = { ...claudeInit, tools: ["WebSearch"] };

/** The use of a tool, and what Claude Code 2.1.358 reports of its result. */
export function claudeToolUse(name: string, result: unknown): unknown[] {
  const id = "toolu_1";
  return [
    {
      type: "assistant",
      message: { content: [{ type: "tool_use", id, name, input: { query: "words" } }] },
    },
    {
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: id, content: "text" }] },
      tool_use_result: result,
    },
  ];
}

export function claudeFound({ pages, text }: FoundOnTheWeb): ModelRunResult {
  return jsonLines(
    0,
    claudeSearchInit,
    claudeRateLimit(),
    ...claudeToolUse("WebSearch", {
      query: "words",
      results: [{ tool_use_id: "srvtoolu_1", content: pages }, "a text"],
      searchCount: 1,
    }),
    claudeResult(text ?? pages.map(({ title, url }) => `${title} says so (${url}).`).join("\n")),
  );
}

/** Whether Claude Code was started to search, not to answer. */
export function isSearch(run: ModelRun): boolean {
  return run.args[run.args.indexOf("--tools") + 1] === "WebSearch";
}

/** Claude Code with its search tool; any other run goes to `otherwise`. */
export function scriptedClaudeSearch(
  find: (question: string) => FoundOnTheWeb | Error,
  otherwise: ModelRunner = scriptedClaude(() => new Error("must not be asked")),
): ModelRunner {
  return (run) => {
    if (!isSearch(run)) {
      return otherwise(run);
    }
    const { question } = JSON.parse(run.input) as { question: string };
    const found = find(question);
    return Promise.resolve(
      found instanceof Error
        ? jsonLines(
            1,
            claudeSearchInit,
            claudeResult("API Error: 500", { is_error: true, api_error_status: 500 }),
          )
        : claudeFound(found),
    );
  };
}

export const harmlessCodexTools: unknown[] = [
  { type: "function", name: "update_plan" },
  { type: "function", name: "request_user_input" },
];

export function codexAnswer(text: string): ModelRunResult {
  return jsonLines(
    0,
    { type: "thread.started", thread_id: "t" },
    { type: "turn.started" },
    { type: "item.completed", item: { id: "item_0", type: "agent_message", text } },
    { type: "turn.completed", usage: {} },
  );
}

export function codexFailure(message: string): ModelRunResult {
  return jsonLines(
    1,
    { type: "turn.started" },
    { type: "error", message },
    { type: "turn.failed", error: { message } },
  );
}

/** Where a run was told to send its requests, when not to the vendor. */
export function loopbackOf(run: ModelRun): string | undefined {
  return run.args
    .map((argument) => /^openai_base_url="(http:\/\/127\.0\.0\.1:\d+\/v1)"$/.exec(argument)?.[1])
    .find((url) => url !== undefined);
}

/** Codex as far as the adapter sees it: it sends its tools where it is told to. */
export function scriptedCodex(
  answer: (run: ModelRun) => ModelRunResult,
  request: () => unknown = () => ({ tools: harmlessCodexTools, input: [] }),
  version: () => string = () => "codex-cli 0.146.0",
): ModelRunner {
  return async (run) => {
    if (run.args.includes("--version")) {
      return { status: 0, stdout: `${version()}\n` };
    }
    const url = loopbackOf(run);
    if (url === undefined) {
      return answer(run);
    }
    const body = request();
    if (body !== undefined) {
      await fetch(`${url}/responses`, { method: "POST", body: JSON.stringify(body) });
    }
    return codexFailure("probe");
  };
}

export function answeringCodex(answer: Answering): ModelRunner {
  return scriptedCodex((run) => {
    const written = answer(readQuestion(run));
    return written instanceof Error
      ? codexFailure("stream disconnected")
      : codexAnswer(written);
  });
}

function answeringOllama(answer: Answering): FetchLike {
  return (_url, init) => {
    const { messages, format } = JSON.parse(textBody(init)) as {
      messages: { role: "user" | "assistant" | "system"; content: string }[];
      format?: ModelQuestion["schema"];
    };
    const written = answer({
      instructions: messages[0]?.content ?? "",
      messages: messages.slice(1) as ModelQuestion["messages"],
      ...(format === undefined ? {} : { schema: format }),
    });
    return written instanceof Error
      ? Promise.reject(written)
      : Promise.resolve(jsonResponse({ message: { content: written } }));
  };
}

/** Every real adapter, opened on a scripted runtime. */
export const openAdapter: Record<
  MainModel,
  (answer: Answering) => AnswerSynthesisProvider
> = {
  local: (answer) =>
    createOllamaProvider({
      config: { ollamaHost: "http://127.0.0.1:11434", model: "test-model" },
      fetch: answeringOllama(answer),
    }),
  "claude-subscription": (answer) =>
    createClaudeProvider({
      model: "sonnet",
      claude: createClaudeCode({ environment: {}, run: scriptedClaude(answer) }),
    }),
  "codex-subscription": (answer) =>
    createCodexProvider({ model: "gpt-5.5", environment: {}, run: answeringCodex(answer) }),
};

export const openWithModel = (model: MainModel): OpenWithModel => (content) =>
  openAdapter[model](() => content);

/** Every chat is served by this provider, which stands for the local one. */
export function onlyLocal(local: AnswerSynthesisProvider): Models {
  const never = (): Promise<never> =>
    Promise.reject(new Error("A cloud model was asked."));
  const cloud: AnswerSynthesisProvider = {
    synthesize: never,
    summarize: never,
    converse: never,
    structure: never,
  };
  return {
    main: "local",
    providers: {
      local,
      "claude-subscription": cloud,
      "codex-subscription": cloud,
    },
  };
}
