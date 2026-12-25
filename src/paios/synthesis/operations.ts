import { ModelOutputError } from "./model-error.js";
import {
  buildAssistPrompt,
  buildSummaryPrompt,
  buildSynthesisPrompt,
  extractCitations,
  type AnswerSynthesisProvider,
} from "./provider.js";
import { matchesSchema, type ObjectSchema } from "./schema.js";

/** One question to a model, in the terms every runtime understands. */
export interface ModelQuestion {
  instructions: string;
  messages: { role: "user" | "assistant"; content: string }[];
  /** The answer must be JSON that fits it. */
  schema?: ObjectSchema;
}

/** Resolves with what the model wrote; rejects with a `ModelError`. */
export type AskModel = (
  question: ModelQuestion,
  failureLabel: string,
) => Promise<string>;

/** What all providers do alike, whichever runtime `ask` reaches. */
export function createSynthesisProvider(ask: AskModel): AnswerSynthesisProvider {
  async function write(
    { system, user }: { system: string; user: string },
    failureLabel: string,
  ): Promise<string> {
    const written = await ask(
      { instructions: system, messages: [{ role: "user", content: user }] },
      failureLabel,
    );
    return written.trim();
  }

  return {
    async structure({ instructions, text, schema }) {
      const written = await ask(
        { instructions, messages: [{ role: "user", content: text }], schema },
        "Structured output failed",
      );
      let value: unknown;
      try {
        value = JSON.parse(written);
      } catch {
        // The parser's own message quotes what the model wrote.
        throw new ModelOutputError("Structured output failed: not valid JSON.");
      }
      if (!matchesSchema(value, schema)) {
        throw new ModelOutputError(
          "Structured output failed: it does not fit the schema.",
        );
      }
      return value;
    },

    async synthesize(request) {
      const { records, web, preferences } = request;
      const known = preferences?.entries ?? [];
      if (records.length === 0 && web === undefined && known.length === 0) {
        return { outcome: "no-sources", answer: "", citedRecordIds: [] };
      }
      const answer = await write(
        buildSynthesisPrompt(request),
        "Answer synthesis failed",
      );
      return {
        outcome: answer.length === 0 ? "refused" : "answered",
        answer,
        citedRecordIds: extractCitations(answer, [...records, ...known]),
      };
    },

    async summarize(request) {
      const recordIds = request.records.map((record) => record.recordId);
      if (request.records.length === 0) {
        return { summary: "", recordIds };
      }
      const summary = await write(buildSummaryPrompt(request), "Summary failed");
      return { summary, recordIds };
    },

    async converse(request) {
      const { system, messages } = buildAssistPrompt(request);
      const reply = await ask(
        { instructions: system, messages },
        "Assist conversation failed",
      );
      return { reply: reply.trim() };
    },
  };
}
