import type { FoundPage } from "./web-search-provider.js";

/**
 * Keeps addresses that came from anywhere but the search itself out of a reply
 * (ADR-0009 §8). A web page can make a model write any text, so the text of a
 * model never holds something to tap: links are taken out, and what Telegram
 * would turn into a link or a command by itself is broken up.
 */

/** A page to list in a reply. */
export interface WebPage extends FoundPage {
  /** Stands for the page in what the models read and write. */
  id: string;
}

/** More are neither shown to the model nor listed. */
export const maxWebPages = 8;
const maxAddressLength = 1_000;
const maxTitleLength = 80;

/** The bound keeps a long text without a link from being read over and over. */
const link = /\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s<>"'`|\\^{}[\]]+/gi;

/** The address in its one normal form; undefined when it is not to be shown. */
export function webAddress(written: string): string | undefined {
  if (!URL.canParse(written)) {
    return undefined;
  }
  const url = new URL(written);
  const isPlain =
    (url.protocol === "https:" || url.protocol === "http:") &&
    // `https://bank.example@other.example` opens the latter.
    url.username === "" &&
    url.password === "";
  return isPlain && url.href.length <= maxAddressLength ? url.href : undefined;
}

/** Shows nothing, and ends a link, a mention, and a command for Telegram. */
const wordJoiner = "\u2060";

function withoutTaps(text: string): string {
  return text
    // example.com, and an address of four numbers
    .replace(/(?<=[\p{L}\p{N}_-])\.(?=\p{L})/gu, `.${wordJoiner}`)
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, (address) =>
      address.replaceAll(".", `.${wordJoiner}`),
    )
    // @name, #tag, and /command
    .replace(/([@#])(?=[\p{L}\p{N}_])/gu, `$1${wordJoiner}`)
    .replace(/(?<![\p{L}\p{N}])\/(?=[\p{L}\p{N}_])/gu, `/${wordJoiner}`);
}

/** Turns the order of the letters around it, so a text can look like another. */
const directionMarks = /[\u202a-\u202e\u2066-\u2069]/g;

/**
 * Text from outside as one short line with nothing to tap in it; empty when
 * nothing is left of it.
 */
export function plainLine(text: string, maxLength: number): string {
  const line = withoutTaps(text.replace(link, " ").replace(directionMarks, ""))
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
  const characters = [...line];
  return characters.length <= maxLength
    ? line
    : `${characters.slice(0, maxLength - 1).join("")}…`;
}

/** However the page names itself, or its host when it does not. */
function plainTitle({ title }: FoundPage, address: string): string {
  return (
    plainLine(title, maxTitleLength) ||
    plainLine(new URL(address).hostname, maxTitleLength)
  );
}

/** The address at the start of `written`, without what follows it in a text. */
function pageAt(
  written: string,
  byAddress: ReadonlyMap<string, WebPage>,
): { page: WebPage | undefined; rest: string } {
  const ending = /[.,;:!?)*_~]*$/.exec(written)?.[0].length ?? 0;
  for (let cut = 0; cut <= ending; cut += 1) {
    const end = written.length - cut;
    const page = byAddress.get(webAddress(written.slice(0, end)) ?? "");
    if (page !== undefined) {
      return { page, rest: written.slice(end) };
    }
  }
  return { page: undefined, rest: written.slice(written.length - ending) };
}

/**
 * The text with `[web-1]` in place of the address of a page that the search
 * found, and without any other link.
 */
export function withPageMarks(text: string, pages: readonly WebPage[]): string {
  const byAddress = new Map(pages.map((page) => [page.url, page]));
  const marked = text
    // [title](address) becomes: title (address)
    .replace(/\[([^[\]\n]*)\]\((?=[a-z][a-z0-9+.-]*:)/gi, "$1 (")
    .replace(link, (written) => {
      const { page, rest } = pageAt(written, byAddress);
      return `${page === undefined ? "" : `[${page.id}]`}${rest}`;
    })
    .replace(/\(\s*(\[web-\d+\])\s*\)/g, "$1")
    .replace(/ ?(?:\(\s*\)|<\s*>)/g, "");
  return withoutTaps(marked);
}

/**
 * The pages to show, each once: first those that the findings name, then the
 * others in the order of the search.
 */
export function pagesToShow(found: readonly FoundPage[], findings: string): WebPage[] {
  const byAddress = new Map<string, WebPage>();
  for (const page of found) {
    const url = webAddress(page.url);
    if (url !== undefined && !byAddress.has(url)) {
      byAddress.set(url, { id: "", title: plainTitle(page, url), url });
    }
  }
  const named = [...findings.matchAll(link)]
    .map(([written]) => pageAt(written, byAddress).page)
    .filter((page) => page !== undefined);
  return [...new Set([...named, ...byAddress.values()])]
    .slice(0, maxWebPages)
    .map((page, index) => ({ ...page, id: `web-${index + 1}` }));
}
