import type { FetchLike } from "../http-fetch.js";
import type { SynthesisConfig } from "../telegram/config.js";
import { ModelError } from "./model-error.js";
import { createSynthesisProvider } from "./operations.js";
import type { AnswerSynthesisProvider } from "./provider.js";

/**
 * Set on every request: the runtime's own default varies, and it cuts a longer
 * prompt without saying so. `maxSummaryCharacters` in `telegram/ask.ts`
 * is chosen to fit.
 */
const contextWindowTokens = 8_192;

export interface OllamaProviderOptions {
  config: SynthesisConfig;
  fetch: FetchLike;
}

function extractContent(payload: unknown): string {
  if (typeof payload === "object" && payload !== null) {
    const message = (payload as { message?: { content?: unknown } }).message;
    if (typeof message?.content === "string") {
      return message.content;
    }
  }
  return "";
}

/**
 * Local Ollama answer-synthesis adapter (ADR-0006). Uses the chat HTTP API via
 * the built-in fetch boundary; no runtime dependency. Personal content stays
 * local because the runtime is local. Errors never include the answer body,
 * retrieved content, or host secrets.
 */
export function createOllamaProvider(
  options: OllamaProviderOptions,
): AnswerSynthesisProvider {
  return createSynthesisProvider(
    async ({ instructions, messages, schema }, failureLabel) => {
      let status: number;
      try {
        const response = await options.fetch(
          `${options.config.ollamaHost}/api/chat`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              model: options.config.model,
              stream: false,
              options: { temperature: 0.1, num_ctx: contextWindowTokens },
              messages: [{ role: "system", content: instructions }, ...messages],
              ...(schema === undefined ? {} : { format: schema }),
            }),
          },
        );
        if (response.ok) {
          return extractContent(await response.json());
        }
        ({ status } = response);
      } catch {
        throw new ModelError(`${failureLabel}: the model runtime is unreachable.`);
      }
      throw new ModelError(
        `${failureLabel}: model runtime returned status ${status}.`,
      );
    },
  );
}
