import * as assert from "node:assert/strict";
import { createHash } from "node:crypto";

/**
 * Reads the HTML file of a report as a phone would: strictly enough to notice
 * a tag that came out of a chat text, and with a layout of its own, so that a
 * wrong estimate in the product does not confirm itself.
 */

export interface PageElement {
  tag: string;
  attributes: Map<string, string>;
  children: (PageElement | string)[];
}

const voidTags = new Set(["meta", "br", "hr"]);

function decode(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

const doctype = "<!doctype html>";

export function readPage(html: string): PageElement {
  assert.ok(html.startsWith(doctype));
  return readMarkup(html.slice(doctype.length));
}

/** Reads an SVG drawing just as strictly. */
export function readDrawing(svg: string): PageElement {
  const root = readMarkup(svg);
  assert.deepEqual(elementsIn(root).filter(({ tag }) => !drawingTags.has(tag)), []);
  return root;
}

const drawingTags = new Set("svg rect text line path circle".split(" "));

function readMarkup(html: string): PageElement {
  const root: PageElement = { tag: "#page", attributes: new Map(), children: [] };
  const open = [root];
  const token = /<(\/?)([a-z][a-z0-9]*)((?:\s+[a-zA-Z0-9-]+(?:="[^"<>]*")?)*)\s*>|([^<]+)/gy;
  while (token.lastIndex < html.length) {
    const at = token.lastIndex;
    const match = token.exec(html);
    assert.ok(match, `not well formed at: ${html.slice(at, at + 60)}`);
    const [, closing, tag, written = "", text] = match;
    const parent = open.at(-1)!;
    if (text !== undefined) {
      assert.ok(parent.tag === "style" || !text.includes(">"), "a bare > in a text");
      parent.children.push(parent.tag === "style" ? text : decode(text));
    } else if (closing === "/") {
      assert.equal(parent.tag, tag);
      open.pop();
    } else {
      const attributes = new Map(
        [...written.matchAll(/([a-zA-Z0-9-]+)(?:="([^"]*)")?/g)].map(
          ([, name = "", value = ""]) => [name, decode(value)] as const,
        ),
      );
      const element = { tag: tag!, attributes, children: [] };
      parent.children.push(element);
      if (!voidTags.has(element.tag)) {
        open.push(element);
      }
    }
  }
  assert.equal(open.length, 1, "a tag is left open");
  return root;
}

export function elementsIn(element: PageElement): PageElement[] {
  return element.children.flatMap((child) =>
    typeof child === "string" ? [] : [child, ...elementsIn(child)],
  );
}

export function textIn(element: PageElement): string {
  return element.children
    .map((child) => (typeof child === "string" ? child : textIn(child)))
    .join("");
}

export function classed(element: PageElement, name: string): PageElement[] {
  return elementsIn(element).filter((one) => one.attributes.get("class")?.split(" ").includes(name));
}

/** `overview`, `timeline`, `slides`, or `report`, as the page is built. */
export function formOf(page: PageElement): string | undefined {
  const [body] = elementsIn(page).filter(({ tag }) => tag === "body");
  return body?.attributes.get("class");
}

/** The parts of the report itself, without its list of sources. */
export function sectionsOf(page: PageElement): PageElement[] {
  return classed(page, "section");
}

const harmlessTags = new Set(
  "html head meta title style body main header h1 p ol ul li details summary section div span time".split(" "),
);

/** Whatever could reach out of the file or run in it. Empty for a sealed file. */
export function leaksOf(page: PageElement): string[] {
  const elements = elementsIn(page);
  const styles = elements.filter(({ tag }) => tag === "style").map(textIn);
  const policy =
    elements
      .find(({ attributes }) => attributes.get("http-equiv") === "Content-Security-Policy")
      ?.attributes.get("content") ?? "";
  const hashes = styles.map(
    (style) => `'sha256-${createHash("sha256").update(style).digest("base64")}'`,
  );
  return [
    ...(policy.split("; ").includes("default-src 'none'") ? [] : ["no policy"]),
    ...(policy.split("; ").includes(`style-src ${hashes.join(" ")}`) ? [] : ["wrong style hash"]),
    ...(/https?:|unsafe|\*/.test(policy) ? ["a policy with holes"] : []),
    ...styles.filter((style) => /url\(|@import|https?:/i.test(style)),
    ...elements.filter(({ tag }) => !harmlessTags.has(tag)).map(({ tag }) => `<${tag}>`),
    ...elements.flatMap(({ attributes }) =>
      [...attributes.keys()].filter((name) => /^(on.*|src.*|href|style|action|data|poster)$/.test(name)),
    ),
    ...elements.flatMap(({ attributes }) =>
      attributes.get("http-equiv")?.toLowerCase() === "refresh" ? ["refresh"] : [],
    ),
  ];
}

export const phone = { width: 390, height: 844 };

type Rules = Map<string, Map<string, string>>;

function rulesOf(page: PageElement): Rules {
  const css = elementsIn(page)
    .filter(({ tag }) => tag === "style")
    .map(textIn)
    .join("\n")
    .replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
  const rules: Rules = new Map();
  for (const [, selectors = "", body = ""] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const selector of selectors.split(",").map((one) => one.trim())) {
      const rule = rules.get(selector) ?? new Map<string, string>();
      for (const [, name = "", value = ""] of body.matchAll(/([a-z-]+)\s*:\s*([^;]+)/g)) {
        rule.set(name, value.trim());
      }
      rules.set(selector, rule);
    }
  }
  return rules;
}

const px = (value: string | undefined): number => Number(/-?[\d.]+(?=px)/.exec(value ?? "")?.[0] ?? 0);

/** Top, right, bottom, and left of a margin or padding. */
function sides(value: string | undefined): [number, number, number, number] {
  const [top = 0, right = top, bottom = top, left = right] = (value ?? "0").split(/\s+/).map(px);
  return [top, right, bottom, left];
}

const blockTags = new Set("html body main header h1 p ol ul li details summary section div".split(" "));

/** How tall the page is on a phone as it opens, or with everything unfolded. */
export function heightOf(page: PageElement, { unfolded = false } = {}): number {
  const rules = rulesOf(page);
  const valueOf = (element: PageElement, name: string): string | undefined =>
    [...(element.attributes.get("class")?.split(" ") ?? []).map((one) => `.${one}`), element.tag]
      .map((selector) => rules.get(selector)?.get(name))
      .find((value) => value !== undefined);
  const isBlock = (child: PageElement | string): child is PageElement =>
    typeof child !== "string" &&
    (blockTags.has(child.tag) || valueOf(child, "display") === "block");

  function measure(
    element: PageElement,
    outer: { width: number; font: number; line: number },
  ): number {
    const font = px(valueOf(element, "font-size")) || outer.font;
    const line = px(valueOf(element, "line-height")) || outer.line;
    const margin = sides(valueOf(element, "margin"));
    const padding = sides(valueOf(element, "padding"));
    const border = px(valueOf(element, "border"));
    const around = margin[0] + margin[2] + padding[0] + padding[2] + 2 * border;
    const fixed = px(valueOf(element, "height"));
    if (fixed > 0) {
      return margin[0] + margin[2] + fixed;
    }
    const width =
      outer.width - margin[1] - margin[3] - padding[1] - padding[3] - 2 * border;
    const isClosed =
      element.tag === "details" && !element.attributes.has("open") && !unfolded;
    const blocks = element.children
      .filter(isBlock)
      .filter(({ tag }) => !isClosed || tag === "summary");
    if (blocks.length > 0) {
      return blocks.reduce((sum, block) => sum + measure(block, { width, font, line }), around);
    }
    const ems = [...textIn(element)].reduce(
      (sum, character) => sum + (character.codePointAt(0)! > 0x2000 ? 1.25 : 0.55),
      0,
    );
    return around + Math.ceil((ems * font) / width) * line;
  }

  const [body] = elementsIn(page).filter(({ tag }) => tag === "body");
  assert.ok(body);
  return measure(body, { width: phone.width, font: 16, line: 24 });
}
