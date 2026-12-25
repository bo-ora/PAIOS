import * as assert from "node:assert/strict";

import type { RetrievedRecord } from "../../src/paios/synthesis/provider.js";
import {
  structuredOutputContract,
  type OpenWithModel,
} from "./structured-output-contract.js";

const records: RetrievedRecord[] = [
  { recordId: "r-1", title: null, sourceReference: "s/1", text: "secret budget 600" },
  { recordId: "r-2", title: null, sourceReference: "s/2", text: "secret dentist" },
];

/** What every model provider must do, whichever runtime is behind it. */
export const modelProviderContract: {
  claim: string;
  check: (open: OpenWithModel) => Promise<void>;
}[] = [
  {
    claim: "answers and names the cited records",
    check: async (open) => {
      const result = await open(" It is 600 [r-1]. \n").synthesize({
        question: "budget?",
        records,
      });
      assert.deepEqual(result, {
        outcome: "answered",
        answer: "It is 600 [r-1].",
        citedRecordIds: ["r-1"],
      });
    },
  },
  {
    claim: "does not ask the model when there is nothing to work from",
    check: async (open) => {
      const provider = open(new Error("must not be asked"));
      assert.deepEqual(await provider.synthesize({ question: "q", records: [] }), {
        outcome: "no-sources",
        answer: "",
        citedRecordIds: [],
      });
      assert.deepEqual(await provider.summarize({ records: [] }), {
        summary: "",
        recordIds: [],
      });
    },
  },
  {
    claim: "calls an empty answer refused",
    check: async (open) => {
      const { outcome } = await open("").synthesize({ question: "q", records });
      assert.equal(outcome, "refused");
    },
  },
  {
    claim: "summarizes the records",
    check: async (open) => {
      assert.deepEqual(await open("short").summarize({ records }), {
        summary: "short",
        recordIds: ["r-1", "r-2"],
      });
    },
  },
  {
    claim: "converses",
    check: async (open) => {
      const request = { message: "hi", context: [{ role: "user" as const, text: "before" }] };
      assert.deepEqual(await open("hello").converse(request), { reply: "hello" });
    },
  },
  {
    claim: "rejects in words safe to log when the model is down",
    check: async (open) => {
      const provider = open(new Error("down"));
      for (const call of [
        () => provider.synthesize({ question: "secret question", records }),
        () => provider.summarize({ records }),
        () => provider.converse({ message: "secret message", context: [] }),
      ]) {
        await assert.rejects(call(), (error: Error) => !error.message.includes("secret"));
      }
    },
  },
  ...structuredOutputContract,
];
