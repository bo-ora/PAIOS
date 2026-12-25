import * as assert from "node:assert/strict";
import { test } from "node:test";

import { createOllamaProvider } from "../../src/paios/synthesis/ollama-provider.js";
import { fakeSynthesis, jsonResponse, textBody } from "./telegram-fakes.js";
import {
  structuredOutputContract,
  type OpenWithModel,
} from "./structured-output-contract.js";

const config = { ollamaHost: "http://127.0.0.1:11434", model: "test-model" };

const providers: Record<string, OpenWithModel> = {
  "the Ollama adapter": (content) =>
    createOllamaProvider({
      config,
      fetch: () =>
        content instanceof Error
          ? Promise.reject(content)
          : Promise.resolve(jsonResponse({ message: { content } })),
    }),
  "the fake": (content) =>
    fakeSynthesis("", () => {
      if (content instanceof Error) {
        throw content;
      }
      return JSON.parse(content) as unknown;
    }).provider,
};

for (const [name, open] of Object.entries(providers)) {
  for (const { claim, check } of structuredOutputContract) {
    test(`${name} ${claim}`, () => check(open));
  }
}

test("the Ollama adapter sends the schema and keeps the text out of the instructions", async () => {
  let body: Record<string, unknown> = {};
  const provider = createOllamaProvider({
    config,
    fetch: (_url, init) => {
      body = JSON.parse(textBody(init)) as Record<string, unknown>;
      return Promise.resolve(jsonResponse({ message: { content: '{"size":"small"}' } }));
    },
  });
  const schema = {
    type: "object",
    properties: { size: { type: "string", enum: ["small"] } },
    required: ["size"],
    additionalProperties: false,
  } as const;
  await provider.structure({ instructions: "Read the size.", text: "tiny", schema });
  assert.deepEqual(body.format, schema);
  assert.deepEqual(body.messages, [
    { role: "system", content: "Read the size." },
    { role: "user", content: "tiny" },
  ]);
});
