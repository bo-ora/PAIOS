import { fitText, textWidth } from "./page-layout.js";
import type { ChartPoint, ChartSpec } from "./chart-spec.js";
import { escapeText, oneLine } from "./report-page.js";

/**
 * Draws a chart as SVG (ADR-0009 §10). A chat shows the image about a third of
 * its size, so everything is three times as large as it is to look.
 */

export const chartFont = "DejaVu Sans";

const size = { width: 1080, height: 900 };
const edge = 44;
const ink = { strong: "#191919", soft: "#666666" };
const color = { surface: "#ffffff", mark: "#257de0", grid: "#e7e7e7", base: "#c2c2c2" };
const font = { title: 44, axis: 30, tick: 28, value: 28 };
/** The estimate holds for bold letters too, except a few wide ones. */
const boldness = 1.05;
const titleLine = 56;
const maxTitleLines = 2;
const bar = { maxWidth: 66, share: 0.6, radius: 10 };
const dot = { radius: 11, ring: 5 };
/** Room for the value at the end of a mark. */
const valueRoom = 48;
const slant = { degrees: 40, maxLength: 250 };

const xOfSlant = Math.cos((slant.degrees * Math.PI) / 180);
const yOfSlant = Math.sin((slant.degrees * Math.PI) / 180);

/** Without what the font has no picture for; it would show as an empty box. */
function drawable(text: string): string {
  return oneLine(
    text
      .replace(/(?![©®™])\p{Extended_Pictographic}/gu, "")
      .replace(/\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200d|\u20e3|\ufe0e|\ufe0f/gu, "")
      .replace(/[\p{Cs}\p{Co}\p{Cn}]/gu, ""),
  );
}

const round = (value: number): number => Number(value.toFixed(1));

function text(
  kind: string,
  content: string,
  place: { x: number; y: number },
  style: {
    size: number;
    ink?: string;
    anchor?: "start" | "middle" | "end";
    bold?: boolean;
    slanted?: boolean;
  },
): string {
  const [x, y] = [round(place.x), round(place.y)];
  return [
    `<text class="${kind}" x="${x}" y="${y}" font-family="${chartFont}" font-size="${style.size}"`,
    ` fill="${style.ink ?? ink.soft}" text-anchor="${style.anchor ?? "start"}"`,
    style.bold === true ? ' font-weight="700"' : "",
    style.slanted === true ? ` transform="rotate(-${slant.degrees} ${x} ${y})"` : "",
    `>${escapeText(content)}</text>`,
  ].join("");
}

function rule(kind: string, y: number, [left, right]: [number, number]): string {
  const stroke = kind === "baseline" ? color.base : color.grid;
  return `<line class="${kind}" x1="${round(left)}" x2="${round(right)}" y1="${round(y)}" y2="${round(y)}" stroke="${stroke}" stroke-width="3"></line>`;
}

/** The title broken into the lines it may take. */
function titleLines(title: string): string[] {
  const width = (size.width - 2 * edge) / boldness;
  const words = drawable(title).split(" ");
  let first = "";
  while (words.length > 0) {
    const longer = [first, words[0]].join(" ").trim();
    if (textWidth(longer, font.title) > width) {
      break;
    }
    first = longer;
    words.shift();
  }
  const rest = words.join(" ");
  // A first word longer than the line is cut.
  return (first === "" ? [rest] : [first, rest])
    .filter((line) => line !== "")
    .slice(0, maxTitleLines)
    .map((line) => fitText(line, font.title, width));
}

/** Millions are written short; `decimals` is how many are shown at most. */
function format(value: number, decimals: number, isShort: boolean): string {
  const [unit, letter] = !isShort
    ? [1, ""]
    : Math.abs(value) >= 1e9
      ? [1e9, "B"]
      : Math.abs(value) >= 1e6
        ? [1e6, "M"]
        : [1, ""];
  return `${(value / unit)
    .toLocaleString("en-US", { maximumFractionDigits: decimals })
    .replaceAll(",", "\u00a0")
    .replace("-", "−")}${letter}`;
}

interface Scale {
  low: number;
  high: number;
  ticks: { value: number; label: string }[];
}

/** Round steps that hold all values. Bars have to start at zero. */
export function scaleFor(values: readonly number[], fromZero: boolean): Scale {
  let [low, high] = [Math.min(...values), Math.max(...values)];
  if (fromZero || (low > 0 && low < high / 2)) {
    [low, high] = [Math.min(low, 0), Math.max(high, 0)];
  }
  if (low === high) {
    const around = Math.abs(low) / 10 || 1;
    [low, high] = [low === 0 ? 0 : low - around, high + around];
  }
  const rough = (high - low) / 5;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 2.5, 5].find((one) => one * power >= rough) ?? 10) * power;
  const [first, last] = [Math.floor(low / step), Math.ceil(high / step)];
  const isShort = step >= 1e4;
  // As many as tell two neighbouring steps apart.
  const decimals = isShort
    ? 2
    : Math.min(10, Math.max(0, 1 - Math.floor(Math.log10(step))));
  const ticks = Array.from({ length: last - first + 1 }, (_, index) => {
    const value = Number(((first + index) * step).toPrecision(12));
    return { value, label: format(value, decimals, isShort) };
  });
  return { low: ticks[0]?.value ?? low, high: ticks.at(-1)?.value ?? high, ticks };
}

interface Mark {
  x: number;
  /** Where the value is. */
  y: number;
  point: ChartPoint;
}

/** Round at the end of the value, square where it stands on the baseline. */
function barOf({ x, y }: Mark, zero: number, width: number): string {
  const [left, right] = [round(x - width / 2), round(x + width / 2)];
  const height = Math.abs(zero - y);
  const curve = Math.min(bar.radius, height, width / 2);
  const inward = y <= zero ? curve : -curve;
  const [end, base] = [round(y), round(zero)];
  const shoulder = round(y + inward);
  return `<path class="point" fill="${color.mark}" d="M${left} ${base}V${shoulder}Q${left} ${end} ${round(left + curve)} ${end}H${round(right - curve)}Q${right} ${end} ${right} ${shoulder}V${base}Z"></path>`;
}

function lineThrough(marks: readonly Mark[]): string {
  const path = marks.map(({ x, y }) => `${round(x)} ${round(y)}`).join("L");
  return [
    `<path class="line" fill="none" stroke="${color.mark}" stroke-width="6" stroke-linejoin="round" stroke-linecap="round" d="M${path}"></path>`,
    ...marks.map(
      ({ x, y }) =>
        `<circle class="point" cx="${round(x)}" cy="${round(y)}" r="${dot.radius}" fill="${color.mark}" stroke="${color.surface}" stroke-width="${dot.ring}"></circle>`,
    ),
  ].join("\n");
}

/** Whether the value is written under its mark, out of the way of what is drawn. */
function isBelow(marks: readonly Mark[], index: number, kind: ChartSpec["kind"]): boolean {
  const { y, point } = marks[index]!;
  if (kind === "bars") {
    return point.value < 0;
  }
  const beside = [marks[index - 1], marks[index + 1]].filter((one) => one !== undefined);
  return beside.reduce((sum, one) => sum + (one.y - y), 0) < 0;
}

export function drawChart({ kind, title, xTitle, yTitle, points }: ChartSpec): string {
  const values = points.map(({ value }) => value);
  const { low, high, ticks } = scaleFor(values, kind === "bars");
  const heading = titleLines(title);
  const inner = size.width - 2 * edge;

  const left =
    edge + Math.max(...ticks.map(({ label }) => textWidth(label, font.tick))) + 16;
  const right = size.width - edge;
  const slot = (right - left) / points.length;
  const center = (index: number): number => left + slot * (index + 0.5);

  const labels = points.map(({ label }) => drawable(label) || "–");
  const isSlanted = labels.some((label) => textWidth(label, font.tick) > slot - 12);
  // A slanted label ends under its mark and must not begin left of the image.
  const shown = labels.map((label, index) =>
    isSlanted
      ? fitText(label, font.tick, Math.min(slant.maxLength, (center(index) - 12) / xOfSlant))
      : label,
  );
  const labelRoom = isSlanted
    ? Math.max(...shown.map((label) => textWidth(label, font.tick))) * yOfSlant + 36
    : 44;

  const titleBottom = edge + heading.length * titleLine;
  const top = titleBottom + font.axis + 48;
  const bottom = size.height - edge - font.axis - 20 - labelRoom;
  const needsRoomBelow = kind === "line" || low < 0;
  const ceiling = top + valueRoom;
  const floor = needsRoomBelow ? bottom - valueRoom : bottom;
  const heightOf = (value: number): number =>
    floor - ((value - low) / (high - low)) * (floor - ceiling);

  const marks = points.map((point, index) => ({
    x: center(index),
    y: heightOf(point.value),
    point,
  }));
  const written = values.map((value) => format(value, 2, Math.abs(value) >= 1e6));
  const hasRoom = written.every((value) => textWidth(value, font.value) <= slot - 8);
  const across: [number, number] = [left, right];

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}" viewBox="0 0 ${size.width} ${size.height}">`,
    `<rect class="surface" width="${size.width}" height="${size.height}" fill="${color.surface}"></rect>`,
    ...heading.map((line, index) =>
      text(
        "title",
        line,
        { x: edge, y: edge + font.title + index * titleLine },
        { size: font.title, ink: ink.strong, bold: true },
      ),
    ),
    text(
      "y-title",
      fitText(drawable(yTitle) || "Value", font.axis, inner),
      { x: edge, y: titleBottom + font.axis + 12 },
      { size: font.axis },
    ),
    ...ticks.flatMap(({ value, label }) => {
      const y = heightOf(value);
      return [
        rule("grid", y, across),
        text(
          "tick",
          label,
          { x: left - 16, y: y + font.tick * 0.36 },
          { size: font.tick, anchor: "end" },
        ),
      ];
    }),
    ...(kind === "bars"
      ? marks.map((mark) =>
          barOf(mark, heightOf(0), Math.min(bar.maxWidth, slot * bar.share)),
        )
      : [lineThrough(marks)]),
    rule("baseline", kind === "bars" ? heightOf(0) : heightOf(low), across),
    ...(hasRoom
      ? marks.map(({ x, y }, index) =>
          text(
            "value",
            written[index] ?? "",
            { x, y: isBelow(marks, index, kind) ? y + font.value + 14 : y - 18 },
            { size: font.value, ink: ink.strong, anchor: "middle" },
          ),
        )
      : []),
    ...shown.map((label, index) =>
      text(
        "label",
        label,
        { x: center(index) + (isSlanted ? 8 : 0), y: bottom + (isSlanted ? 32 : 40) },
        { size: font.tick, anchor: isSlanted ? "end" : "middle", slanted: isSlanted },
      ),
    ),
    text(
      "x-title",
      fitText(drawable(xTitle) || "Item", font.axis, inner),
      { x: (left + right) / 2, y: size.height - edge },
      { size: font.axis, anchor: "middle" },
    ),
    "</svg>",
  ].join("\n");
}
