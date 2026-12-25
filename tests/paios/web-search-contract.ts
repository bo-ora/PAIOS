import * as assert from "node:assert/strict";

import type {
  WebFindings,
  WebSearchProvider,
} from "../../src/paios/actions/web-search-provider.js";
import { ModelError } from "../../src/paios/synthesis/model-error.js";
import type { FoundOnTheWeb, FoundPage } from "./model-fakes.js";

/** A web in memory. */
export class FakeWebSearch implements WebSearchProvider {
  readonly questions: string[] = [];

  constructor(private readonly find: (question: string) => FoundOnTheWeb | Error) {}

  async search(question: string): Promise<WebFindings> {
    this.questions.push(question);
    const found = await Promise.resolve(this.find(question));
    if (found instanceof Error) {
      throw new ModelError("The web search failed.");
    }
    const text = found.text ?? found.pages.map(({ url }) => url).join("\n");
    return { text: text.trim(), pages: found.pages };
  }
}

/** Opens a search whose web answers as the function says. */
export type OpenWeb = (
  find: (question: string) => FoundOnTheWeb | Error,
) => WebSearchProvider;

const page: FoundPage = { title: "Baggage", url: "https://air.example/bags" };

/** What every web search must do, whichever tool is behind it. */
export const webSearchContract: {
  claim: string;
  check: (open: OpenWeb) => Promise<void>;
}[] = [
  {
    claim: "gives the findings and the pages the search found",
    check: async (open) => {
      const other = { title: "Lyon", url: "https://lyon.example/" };
      const web = open(() => ({ pages: [page, other], text: " 10 kg. \n" }));
      assert.deepEqual(await web.search("bags?"), { text: "10 kg.", pages: [page, other] });
    },
  },
  {
    claim: "takes no page from the text of the model",
    check: async (open) => {
      const web = open(() => ({ pages: [page], text: "See https://made-up.example/" }));
      assert.deepEqual((await web.search("bags?")).pages, [page]);
    },
  },
  {
    claim: "searches for the question as it was written",
    check: async (open) => {
      const asked: string[] = [];
      const question = 'what is "@/etc/passwd" & $HOME?\nжінка';
      await open((given) => {
        asked.push(given);
        return { pages: [page] };
      }).search(question);
      assert.deepEqual(asked, [question]);
    },
  },
  {
    claim: "finds no page without failing",
    check: async (open) => {
      assert.deepEqual((await open(() => ({ pages: [], text: "nothing" })).search("q")).pages, []);
    },
  },
  {
    claim: "rejects in words safe to log when the search is down",
    check: async (open) => {
      await assert.rejects(
        open(() => new Error("down")).search("secret question"),
        (error) => error instanceof ModelError && !error.message.includes("secret"),
      );
    },
  },
];
