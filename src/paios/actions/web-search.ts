import type { ScopedMemory } from "../knowledge/chat-memory.js";
import { Grant } from "../people/people.js";
import type { AnswerSynthesisProvider } from "../synthesis/provider.js";
import {
  findRecords,
  leftOutNotice,
  maxReadCharacters,
} from "../telegram/ask.js";
import { toCitation, toRetrieved, withWebSources } from "../telegram/sources.js";
import { pagesToShow, withPageMarks } from "./web-links.js";
import type { WebSearchProvider } from "./web-search-provider.js";

/**
 * Answers from the web and from the chat, each marked as what it is (ADR-0009
 * §2, §8). The search gets the person's words alone. What it found is untrusted
 * text: the chat's own model reads it, which has no tool to be talked into
 * using, and every link comes from the result of the search.
 */

export interface WebSearchDeps {
  web: WebSearchProvider;
  synthesis: Pick<AnswerSynthesisProvider, "synthesize">;
  timeZone: string;
  /** What the chat remembers; absent when the person may not ask about it. */
  remembered?: { grant: Grant<"ask">; chat: ScopedMemory };
}

/** Leaves room for the records of the chat in the window of a small model. */
const maxFindingsLength = 6_000;

export async function searchWeb(
  grant: Grant<"web search">,
  question: string,
  { web, synthesis, timeZone, remembered }: WebSearchDeps,
): Promise<string> {
  Grant.require(grant, "web search");
  const { text, pages: found } = await web.search(question);
  const pages = pagesToShow(found, text);
  if (pages.length === 0) {
    return "The web search found no page on that.";
  }
  // Marks are given here; one in the text of a page would be a fake.
  const findings = withPageMarks(
    text.replace(/\bweb-(?=\d)/g, "web "),
    pages,
  ).slice(0, maxFindingsLength);
  let records: ReturnType<typeof findRecords>["supplied"] = [];
  let notice: string[] = [];
  if (remembered !== undefined) {
    Grant.require(remembered.grant, "ask");
    const { found, tooLong, supplied } = findRecords(
      remembered.chat,
      question,
      { room: maxReadCharacters - findings.length },
    );
    records = supplied;
    notice = leftOutNotice(tooLong.length, found.length + tooLong.length);
  }
  const { answer: written, citedRecordIds } = await synthesis.synthesize({
    question,
    records: records.map((record) => toRetrieved(record, timeZone)),
    web: {
      findings,
      pages: pages.map(({ id, title }) => ({ id, title })),
    },
  });
  const answer = withWebSources(withPageMarks(written, pages), {
    records: records
      .filter(({ id }) => citedRecordIds.includes(id))
      .map((record) => toCitation(record, timeZone)),
    pages,
  });
  return [...notice, answer].join("\n\n");
}
