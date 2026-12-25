import { createHash } from "node:crypto";

import type { TextFile } from "../telegram/messaging.js";
import {
  countOpen,
  fitHeading,
  fitLead,
  fitTitle,
  styleSheet,
} from "./page-layout.js";
import type { ReportForm, ReportSection, ReportSpec } from "./report-spec.js";

/**
 * Turns a report into one HTML file (ADR-0009 §10). The templates are fixed and
 * every text in them is escaped. There is no script: parts unfold through
 * `<details>`. The policy blocks every load and allows this style sheet alone.
 */

export interface ReportSource {
  id: string;
  /** Who said it, when, and where. */
  label: string;
  text: string;
}

const styleHash = createHash("sha256").update(styleSheet).digest("base64");
const policy = [
  "default-src 'none'",
  `style-src 'sha256-${styleHash}'`,
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/** As much of a message as a report is made from. */
export const maxQuoteLength = 600;
const maxNameLength = 60;

/** Without control characters and marks that turn the direction of a text. */
function plain(text: string): string {
  return text
    .replace(/[\u202a-\u202e\u2066-\u2069]/gu, "")
    .replace(/(?!\n)\p{Cc}/gu, " ");
}

/** Safe in HTML and in SVG. */
export function escapeText(text: string): string {
  return plain(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export const oneLine = (text: string): string => plain(text).replace(/\s+/gu, " ").trim();

export function clipQuote(text: string): string {
  const characters = [...text];
  return characters.length <= maxQuoteLength
    ? text
    : `${characters.slice(0, maxQuoteLength).join("")}…`;
}

function pointsOf(details: string): string[] {
  return details
    .split("\n")
    .map((line) => oneLine(line).replace(/^[-*•]\s+/u, ""))
    .filter((line) => line !== "");
}

interface Part {
  heading: string;
  date?: string;
  points: string[];
  /** The numbers of its sources in the list. */
  numbers: number[];
}

function dateLine(date: string | undefined): string {
  if (date === undefined) {
    return "";
  }
  const shown = new Date(date).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  return `<time class="date" datetime="${date}">${shown}</time>`;
}

function headOf({ heading, date }: Part): string {
  return `${dateLine(date)}<span class="heading">${escapeText(heading)}</span>`;
}

function bodyOf({ points, numbers }: Part): string {
  const [only = ""] = points;
  const text =
    points.length > 1
      ? `<ul class="points">${points.map((point) => `<li class="point">${escapeText(point)}</li>`).join("")}</ul>`
      : `<p class="point">${escapeText(only)}</p>`;
  const refs = `${numbers.length === 1 ? "Source" : "Sources"} ${numbers.join(", ")}`;
  return `<div class="body">${text}<p class="refs">${refs}</p></div>`;
}

function folding(parts: readonly Part[], open: number): string {
  return parts
    .map(
      (part, index) =>
        `<details class="section"${index < open ? " open" : ""}><summary class="head">${headOf(part)}</summary>${bodyOf(part)}</details>`,
    )
    .join("\n");
}

/** One beside the other; each scrolls within its own height. */
function deck(parts: readonly Part[]): string {
  return parts
    .map(
      (part, index) =>
        `<section class="section"><div class="head"><span class="count">${index + 1} / ${parts.length}</span>${headOf(part)}</div>${bodyOf(part)}</section>`,
    )
    .join("\n");
}

/** Each form's own arrangement; `open` is how many parts there is room for. */
const templates: Record<
  ReportForm,
  (parts: readonly Part[], open: number) => string
> = {
  overview: (parts) => `<div class="tree">${folding(parts, 0)}</div>`,
  timeline: (parts, open) => `<div class="line">${folding(parts, open)}</div>`,
  slides: (parts) => `<div class="deck" tabindex="0">${deck(parts)}</div>`,
  report: (parts, open) => `<div class="parts">${folding(parts, open)}</div>`,
};

function sourceList(sources: readonly ReportSource[]): string {
  const items = sources.map(
    ({ label, text }, index) =>
      `<li class="source"><p class="label">${index + 1}. ${escapeText(oneLine(label))}</p><p class="quote">${escapeText(clipQuote(text))}</p></li>`,
  );
  return `<details class="sources"><summary class="head"><span class="listname">Sources (${sources.length})</span></summary><div class="body"><ol class="sourcelist">${items.join("")}</ol></div></details>`;
}

export function fileName(title: string, extension: string): string {
  const words = plain(title).match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const name = [...words.join("-")].slice(0, maxNameLength).join("");
  return `${name === "" ? "report" : name}.${extension}`;
}

/** The sections of a timeline run by date; what has no date comes last. */
function inOrder({ form, sections }: ReportSpec): ReportSection[] {
  const last = "9999";
  return form === "timeline"
    ? [...sections].sort((one, other) =>
        (one.date ?? last) < (other.date ?? last) ? -1 : (one.date ?? last) > (other.date ?? last) ? 1 : 0,
      )
    : sections;
}

/** `sources` is all that the report may name; only what it names is listed. */
export function renderReport(
  spec: ReportSpec,
  sources: readonly ReportSource[],
): TextFile {
  const named = new Set(spec.sections.flatMap(({ sourceIds }) => sourceIds));
  const listed = sources.filter(({ id }) => named.has(id));
  const parts = inOrder(spec).map(
    ({ heading, details, date, sourceIds }): Part => {
      const own = listed.flatMap(({ id }, index) =>
        sourceIds.includes(id) ? [{ index, text: listed[index]!.text }] : [],
      );
      const points = pointsOf(details);
      return {
        heading: fitHeading(oneLine(heading)),
        ...(date === undefined ? {} : { date }),
        // A part must have something to unfold.
        points: points.length > 0 ? points : own.map(({ text }) => oneLine(clipQuote(text))),
        numbers: own.map(({ index }) => index + 1),
      };
    },
  );
  const title = fitTitle(oneLine(spec.title));
  const lead = fitLead(oneLine(spec.overview));
  const open = countOpen(
    { title, lead },
    parts.map(({ heading, date, points }) => ({
      heading,
      hasDate: date !== undefined,
      points,
    })),
  );
  const content = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escapeText(policy)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeText(title)}</title>
<style>${styleSheet}</style>
</head>
<body class="${spec.form}">
<main class="page">
<h1 class="title">${escapeText(title)}</h1>
${lead === "" ? "" : `<p class="lead">${escapeText(lead)}</p>`}
${templates[spec.form](parts, open)}
${sourceList(listed)}
</main>
</body>
</html>
`;
  return { name: fileName(title, "html"), mediaType: "text/html", content };
}
