/**
 * The fixed style sheet of a report and, from the same numbers, how tall a page
 * gets on a phone. Nothing is measured in a browser, so every estimate errs on
 * the tall side.
 */

const phone = { width: 390, height: 844 };
export const maxPageHeight = 2 * phone.height;

interface TextStyle {
  font: number;
  line: number;
  /** Longer texts are cut. */
  maxLines: number;
  /** Below the text. */
  gap: number;
}

const page = { padding: 16 };
const title: TextStyle = { font: 24, line: 32, maxLines: 3, gap: 8 };
const lead: TextStyle = { font: 16, line: 24, maxLines: 6, gap: 16 };
const heading: TextStyle = { font: 16, line: 24, maxLines: 2, gap: 0 };
const small = { font: 14, line: 20 };
const point = { font: 16, line: 24, gap: 8, indent: 20 };
const box = { border: 1, padding: 12, gap: 8, marker: 24 };
const deckHeight = 440;

const pageWidth = phone.width - 2 * page.padding;
const boxWidth = pageWidth - 2 * (box.border + box.padding);

export const styleSheet = `
*{box-sizing:border-box;margin:0;padding:0}
:root{color-scheme:light dark;--back:#fff;--box:#f5f6f8;--text:#1c1e21;--soft:#5b6068;--edge:#d9dce1;--mark:#2563a8}
@media (prefers-color-scheme:dark){:root{--back:#17181b;--box:#212327;--text:#eceef1;--soft:#a4a9b1;--edge:#383b41;--mark:#7db3ea}}
body{background:var(--back);color:var(--text);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-size:16px;line-height:24px;overflow-wrap:anywhere;-webkit-text-size-adjust:100%;text-size-adjust:100%}
.page{max-width:720px;margin:0 auto;padding:${page.padding}px}
.title{font-size:${title.font}px;line-height:${title.line}px;margin:0 0 ${title.gap}px 0}
.lead{font-size:${lead.font}px;line-height:${lead.line}px;margin:0 0 ${lead.gap}px 0;color:var(--soft)}
.section,.sources{display:block;border:${box.border}px solid var(--edge);border-radius:10px;background:var(--box);margin:0 0 ${box.gap}px 0}
.head{display:block;position:relative;cursor:pointer;list-style:none;padding:${box.padding}px ${box.padding + box.marker}px ${box.padding}px ${box.padding}px}
.head::-webkit-details-marker{display:none}
.head::after{content:"+";position:absolute;right:${box.padding}px;top:${box.padding}px;color:var(--mark);font-weight:600}
details[open]>.head::after{content:"\\2212"}
.heading,.listname{display:block;font-size:${heading.font}px;line-height:${heading.line}px;font-weight:600}
.date{display:block;font-size:${small.font}px;line-height:${small.line}px;color:var(--mark)}
.body{padding:0 ${box.padding}px ${box.padding - point.gap}px ${box.padding}px}
.points{padding:0 0 0 ${point.indent}px}
.point{font-size:${point.font}px;line-height:${point.line}px;margin:0 0 ${point.gap}px 0}
.refs{font-size:${small.font}px;line-height:${small.line}px;margin:0 0 ${point.gap}px 0;color:var(--soft)}
.sourcelist{list-style:none}
.source{margin:0 0 ${point.gap}px 0}
.label{font-size:${small.font}px;line-height:${small.line}px;color:var(--soft)}
.quote{font-size:${small.font}px;line-height:${small.line}px}
.tree .section{border-left-color:var(--mark)}
.line .section{border-left-color:var(--mark);border-radius:0 10px 10px 0}
.deck{display:flex;gap:${box.gap}px;height:${deckHeight}px;margin:0 0 ${box.gap}px 0;overflow-x:auto;scroll-snap-type:x mandatory}
.deck .section{flex:0 0 92%;overflow-y:auto;scroll-snap-align:start;margin:0}
.deck .head{cursor:auto}
.deck .head::after{content:none}
.count{display:block;font-size:${small.font}px;line-height:${small.line}px;color:var(--soft)}
`.trim();

/** The width of a character in ems, rather too wide than too narrow. */
function widthOf(character: string): number {
  if (/[\u2000-\u{10ffff}]/u.test(character)) {
    return 1.35;
  }
  if (/[mwMWЖШЩЮФЫжшщюфы@%]/u.test(character)) {
    return 1.05;
  }
  if (/[\p{Ll}\p{Nd}\s\p{P}]/u.test(character)) {
    return 0.66;
  }
  return 0.85;
}

/** How long a text is on one line. */
export function textWidth(text: string, font: number): number {
  return [...text].reduce((sum, one) => sum + widthOf(one) * font, 0);
}

/** How many lines a text takes when it is broken between words. */
function countLines(text: string, font: number, width: number): number {
  let lines = 1;
  let used = 0;
  for (const word of text.split(/(?<=\s)/u)) {
    const length = textWidth(word, font);
    if (used > 0 && used + length > width) {
      lines += 1;
      used = 0;
    }
    // A word longer than a line is broken anywhere.
    const turns = Math.floor((used + length) / width);
    lines += turns;
    used = used + length - turns * width;
  }
  return lines;
}

/** The text, or as much of it as its lines hold. */
function fit(
  text: string,
  { font, maxLines }: Pick<TextStyle, "font" | "maxLines">,
  width: number,
): string {
  if (countLines(text, font, width) <= maxLines) {
    return text;
  }
  const characters = [...text];
  const cut = (length: number): string =>
    `${characters.slice(0, length).join("").trimEnd()}…`;
  let [fits, tooLong] = [0, characters.length];
  while (tooLong - fits > 1) {
    const middle = Math.floor((fits + tooLong) / 2);
    if (countLines(cut(middle), font, width) <= maxLines) {
      fits = middle;
    } else {
      tooLong = middle;
    }
  }
  return cut(fits);
}

/** The text, or as much of it as one line of this width holds. */
export const fitText = (text: string, font: number, width: number): string =>
  fit(text, { font, maxLines: 1 }, width);

const headWidth = boxWidth - box.marker;

export const fitTitle = (text: string): string => fit(text, title, pageWidth);
export const fitLead = (text: string): string => fit(text, lead, pageWidth);
export const fitHeading = (text: string): string => fit(text, heading, headWidth);

export interface PlacedSection {
  heading: string;
  hasDate: boolean;
  points: readonly string[];
}

const foldedBox = 2 * (box.border + box.padding) + box.gap;

function foldedHeight(section: PlacedSection): number {
  return (
    foldedBox +
    (section.hasDate ? small.line : 0) +
    countLines(section.heading, heading.font, headWidth) * heading.line
  );
}

function bodyHeight({ points }: PlacedSection): number {
  const width = boxWidth - point.indent;
  return points.reduce(
    (sum, text) => sum + countLines(text, point.font, width) * point.line + point.gap,
    // The line that names the sources may wrap once.
    2 * small.line + point.gap + box.padding - point.gap,
  );
}

/**
 * How many sections, from the first, can be open before the page is taller than
 * two screens. The folded heads always fit, as each text is cut to its lines.
 */
export function countOpen(
  head: { title: string; lead: string },
  sections: readonly PlacedSection[],
): number {
  let height =
    2 * page.padding +
    countLines(head.title, title.font, pageWidth) * title.line +
    title.gap +
    countLines(head.lead, lead.font, pageWidth) * lead.line +
    lead.gap +
    // The folded list of sources.
    foldedBox +
    heading.line +
    sections.reduce((sum, section) => sum + foldedHeight(section), 0);
  const firstFolded = sections.findIndex((section) => {
    height += bodyHeight(section);
    return height > maxPageHeight;
  });
  return firstFolded < 0 ? sections.length : firstFolded;
}
