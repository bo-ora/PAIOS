import * as assert from "node:assert/strict";

import type { AnswerSynthesisProvider } from "../../src/paios/synthesis/provider.js";
import type { ObjectSchema } from "../../src/paios/synthesis/schema.js";

const schema: ObjectSchema = {
  type: "object",
  properties: {
    size: { type: "string", enum: ["small", "large"] },
    color: { type: "string", enum: ["red", "blue"] },
    note: { type: "string" },
  },
  required: ["size"],
  additionalProperties: false,
};

/** Opens the provider with a model that writes `content`, or is down. */
export type OpenWithModel = (content: string | Error) => AnswerSynthesisProvider;

/** What `structure` must do behind every provider. */
export const structuredOutputContract: {
  claim: string;
  check: (open: OpenWithModel) => Promise<void>;
}[] = [
  {
    claim: "returns output that fits the schema",
    check: async (open) => {
      for (const value of [
        { size: "small" },
        { size: "large", color: "red" },
        { size: "small", note: "with a lid, please" },
      ]) {
        const result = await open(JSON.stringify(value)).structure({
          instructions: "Read the size.",
          text: "a small one",
          schema,
        });
        assert.deepEqual(result, value);
      }
    },
  },
  {
    claim: "rejects output that does not fit",
    check: async (open) => {
      const unfit = [
        "",
        "small",
        '{"size":"small"',
        "null",
        "[]",
        "{}",
        '{"size":"huge"}',
        '{"size":["small"]}',
        '{"size":"small","color":"green"}',
        '{"size":"small","chat_id":"-900"}',
        '{"size":"small","note":7}',
        `{"size":"small","note":"${"x".repeat(1_001)}"}`,
        '{"color":"red"}',
      ];
      for (const content of unfit) {
        await assert.rejects(
          open(content).structure({ instructions: "Read.", text: "secret words", schema }),
          // The words of a chat must not reach a log through an error.
          (error: Error) => !error.message.includes("secret words"),
          content,
        );
      }
    },
  },
  {
    claim: "rejects when the model is down",
    check: async (open) => {
      await assert.rejects(
        open(new Error("down")).structure({ instructions: "Read.", text: "x", schema }),
      );
    },
  },
];
