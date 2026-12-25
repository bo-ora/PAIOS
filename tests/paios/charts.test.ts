import * as assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ChatScope, createChatMemory } from "../../src/paios/knowledge/chat-memory.js";
import { createPeople, Grant } from "../../src/paios/people/people.js";
import { findCopied, readNumbers } from "../../src/paios/reports/chart-numbers.js";
import { drawChart, scaleFor } from "../../src/paios/reports/chart.js";
import {
  maxPoints,
  readChartSpec,
  type ChartKind,
  type ChartSpec,
} from "../../src/paios/reports/chart-spec.js";
import { ChartNotDrawnError, makeReport } from "../../src/paios/reports/make-report.js";
import { paintChart, type ChartPainter } from "../../src/paios/reports/paint-chart.js";
import type { StructureRequest } from "../../src/paios/synthesis/provider.js";
import { readPng, type Pixels } from "./png.js";
import { classed, elementsIn, readDrawing, textIn, type PageElement } from "./report-page.js";

// ---- Numbers as people write them ----

const valuesIn = (text: string): number[] => readNumbers(text).map(({ value }) => value);

for (const [written, first] of [
  ["12300", 12_300],
  ["12 300 грн", 12_300],
  ["12\u00a0300", 12_300],
  ["1'200'300", 1_200_300],
  ["12,300", 12_300],
  ["1.200,50", 1_200.5],
  ["1,200.50", 1_200.5],
  ["12,5", 12.5],
  ["₴300", 300],
  ["12.3k", 12_300],
  ["15 тис. грн", 15_000],
  ["5 к", 5_000],
  ["1,5 млн", 1_500_000],
  ["−40", -40],
  ["-40", -40],
  ["0,750 кг", 0.75],
  ["0.500 kg", 0.5],
  ["-0,750", -0.75],
  ["0.000", 0],
  ["12,000", 12_000],
  ["1,250", 1_250],
] as const) {
  test(`"${written}" is read as ${first}`, () => {
    assert.equal(valuesIn(written)[0], first);
  });
}

test("a number that can be read in several ways has every reading", () => {
  assert.deepEqual(valuesIn("on May 12 300 for food"), [12_300, 12, 300]);
  assert.deepEqual(valuesIn("1,200"), [1_200, 1.2]);
  assert.deepEqual(valuesIn("food -300"), [-300, 300]);
});

test("a number that begins with a zero is never read as grouped thousands", () => {
  assert.deepEqual(valuesIn("0,750 кг"), [0.75]);
  assert.deepEqual(valuesIn("0.500 kg"), [0.5]);
  assert.deepEqual(valuesIn("score 0 750"), [0, 750]);
  assert.deepEqual(findCopied(["0,750"], ["Сир: 0,750 кг"]), [0.75]);
});

test("dates, times, card numbers, and words are no numbers", () => {
  for (const text of ["2026-12-01", "09:30", "01.12.2026", "4111111111111111", "many"]) {
    assert.deepEqual(valuesIn(text), [], text);
  }
  assert.deepEqual(valuesIn("5 km"), [5]);
  assert.deepEqual(valuesIn("5 кг"), [5]);
});

test("a copied number is found however either is written, and serves once", () => {
  assert.deepEqual(findCopied(["12300"], ["Food: 12 300 UAH"]), [12_300]);
  assert.deepEqual(findCopied(["12 300 грн"], ["Їжа 12.3k"]), [12_300]);
  assert.deepEqual(findCopied(["300", "300"], ["300 and 300"]), [300, 300]);
  assert.equal(findCopied(["300", "300"], ["only 300"]), undefined);
  assert.equal(findCopied(["12300", "300"], ["12 300"]), undefined);
  assert.equal(findCopied(["12400"], ["Food: 12 300 UAH"]), undefined);
  assert.equal(findCopied(["a lot"], ["a lot"]), undefined);
});

// ---- What the model wrote ----

const notes = new Map([
  ["1", { id: "m1", said: "July food 12 300, cafes 4 500" }],
  ["2", { id: "m2", said: "August food 13 850" }],
  ["3", { id: "m3", said: "September food 11 900" }],
]);
const filled = {
  holds: "yes",
  kind: "bars",
  title: "Food",
  x_title: "Month",
  y_title: "UAH",
  label1: "July",
  values1: "12 300; 4 500",
  notes1: "1",
  label2: "August",
  values2: "13850",
  notes2: "2",
};

test("the numbers of a point come from its notes and are added up here", () => {
  assert.deepEqual(readChartSpec(filled, notes), {
    unfounded: 0,
    spec: {
      kind: "bars",
      title: "Food",
      xTitle: "Month",
      yTitle: "UAH",
      points: [
        { label: "July", value: 16_800, sourceIds: ["m1"] },
        { label: "August", value: 13_850, sourceIds: ["m2"] },
      ],
    },
  });
});

test("a point with a number that its notes do not hold is left out", () => {
  for (const third of [
    { values3: "99", notes3: "3" },
    { values3: "11 900", notes3: "2" },
    { values3: "11 900", notes3: "44" },
    { values3: "11 900" },
    { values3: "", notes3: "3" },
  ]) {
    const { spec, unfounded } = readChartSpec({ ...filled, label3: "September", ...third }, notes);
    assert.equal(unfounded, 1);
    assert.deepEqual(spec?.points.map(({ label }) => label), ["July", "August"]);
  }
});

test("fewer than two points are no chart", () => {
  assert.equal(readChartSpec({ ...filled, holds: "no" }, notes).spec, undefined);
  assert.equal(readChartSpec({ ...filled, notes2: "1" }, notes).spec, undefined);
});

test("fractions add up without noise", () => {
  const { spec } = readChartSpec(
    { ...filled, values1: "0.1; 0.2" },
    new Map([...notes, ["1", { id: "m1", said: "0.1 and 0.2" }]]),
  );
  assert.equal(spec?.points[0]?.value, 0.3);
});

// ---- The drawing ----

function chart(values: readonly number[], more: Partial<ChartSpec> = {}): ChartSpec {
  return {
    kind: "bars",
    title: "Food spending",
    xTitle: "Month",
    yTitle: "Food, UAH",
    points: values.map((value, index) => ({
      label: `P${index + 1}`,
      value,
      sourceIds: ["m1"],
    })),
    ...more,
  };
}

const draw = (values: readonly number[], more?: Partial<ChartSpec>): PageElement =>
  readDrawing(drawChart(chart(values, more)));

const written = (drawing: PageElement, kind: string): string[] =>
  classed(drawing, kind).map(textIn);

const numberOf = (element: PageElement | undefined, name: string): number =>
  Number(element?.attributes.get(name));

const cases: [string, number[]][] = [
  ["ordinary", [12_300, 13_850, 11_900]],
  ["zero", [0, 0]],
  ["equal", [7, 7, 7]],
  ["negative", [-5, 12, -30]],
  ["all negative", [-5, -12]],
  ["tiny", [0.001, 0.0025]],
  ["huge", [1_500_000, 999_999_999_999]],
  ["close together", [1_000_000, 1_000_003]],
  ["as many as there may be", Array.from({ length: maxPoints }, (_, index) => index * 1_111)],
];

for (const kind of ["bars", "line"] satisfies ChartKind[]) {
  for (const [name, values] of cases) {
    test(`${kind} of ${name} values have a mark each and stay in the image`, () => {
      const drawing = draw(values, { kind });
      assert.equal(classed(drawing, "point").length, values.length);
      const ticks = written(drawing, "tick");
      assert.ok(ticks.length >= 2 && ticks.length <= 8, ticks.join(" "));
      assert.equal(new Set(ticks).size, ticks.length, ticks.join(" "));
      for (const element of elementsIn(drawing)) {
        for (const [attribute, value] of element.attributes) {
          assert.doesNotMatch(value, /NaN|Infinity|undefined/, attribute);
        }
        if (element.tag === "text") {
          assert.ok(numberOf(element, "x") >= 0 && numberOf(element, "x") <= 1_080);
          assert.ok(numberOf(element, "y") >= 0 && numberOf(element, "y") <= 900);
        }
      }
    });
  }
}

test("a scale holds every value; bars start at zero, a line where its values are", () => {
  for (const [, values] of cases) {
    for (const fromZero of [true, false]) {
      const { low, high } = scaleFor(values, fromZero);
      assert.ok(low <= Math.min(...values) && high >= Math.max(...values) && low < high);
      assert.ok(!fromZero || (low <= 0 && high >= 0));
    }
  }
  assert.ok(scaleFor([100, 104], false).low >= 90);
});

test("bars of close values are drawn from zero, so that they look as close", () => {
  assert.ok(written(draw([100, 104]), "tick").includes("0"));
  assert.ok(!written(draw([100, 104], { kind: "line" }), "tick").includes("0"));
});

test("values stand at their marks when all have room, else none does", () => {
  assert.deepEqual(written(draw([12_300, 13_850.5]), "value"), ["12\u00a0300", "13\u00a0850.5"]);
  assert.deepEqual(
    written(draw(Array.from({ length: maxPoints }, () => 123_456.78)), "value"),
    [],
  );
});

test("text from a chat stays text and cannot leave the drawing", () => {
  const hostile = `</text><image href="https://x.example/a.png"/>&"'<script>\u0000\u202e`;
  const drawing = draw([1, 2], {
    title: hostile,
    xTitle: hostile,
    yTitle: hostile,
    points: [1, 2].map((value) => ({ label: hostile, value, sourceIds: ["m1"] })),
  });
  assert.ok(written(drawing, "title").join(" ").startsWith("</text><image"));
  assert.ok(!drawChart(chart([1, 2], { title: hostile })).includes("\u202e"));
});

test("long texts are cut, and emoji are left out as the font has none", () => {
  const long = "Витрати на їжу та напої за весь місяць ".repeat(20);
  const drawing = draw([1, 2, 3], {
    title: long,
    points: [1, 2, 3].map((value) => ({ label: `🍎 ${long}`, value, sourceIds: ["m1"] })),
  });
  const title = written(drawing, "title");
  assert.equal(title.length, 2);
  assert.match(title[1] ?? "", /…$/);
  for (const label of written(drawing, "label")) {
    assert.match(label, /^Витрати.*…$/);
  }
  assert.deepEqual(written(draw([1, 2], { title: "🍎👨‍👩‍👧🇺🇦 Їжа ❤️" }), "title"), ["Їжа"]);
});

// ---- The image ----

const markColor = "#257de0";

/** The middle of every separate mark that one row of the image crosses. */
function marksInRow({ width, at }: Pixels, y: number): number[] {
  const marks: number[] = [];
  let from: number | undefined;
  for (let x = 0; x <= width; x += 1) {
    const isMark = x < width && at(x, y) === markColor;
    if (isMark) {
      from ??= x;
    } else if (from !== undefined) {
      marks.push((from + x - 1) / 2);
      from = undefined;
    }
  }
  return marks;
}

test("the image shows a bar for every point, as high as its value", async () => {
  const spec = chart([10, 20, 30, 40, 50, 60]);
  const drawing = readDrawing(drawChart(spec));
  const image = readPng(await paintChart(drawChart(spec)));
  assert.deepEqual([image.width, image.height], [1_080, 900]);
  assert.equal(image.at(0, 0), "#ffffff");

  const labels = classed(drawing, "label");
  const barsAcross = (value: number): string[] => {
    // The scale runs from the baseline to the highest line of the grid, at 60.
    assert.equal(written(drawing, "tick").at(-1), "60");
    const base = numberOf(classed(drawing, "baseline")[0], "y1");
    const top = numberOf(classed(drawing, "grid").at(-1), "y1");
    const row = Math.round(base - ((base - top) * value) / 60);
    return marksInRow(image, row).map((middle) => {
      const label = labels.find((one) => Math.abs(numberOf(one, "x") - middle) <= 2);
      return label === undefined ? `nothing at ${middle}` : textIn(label);
    });
  };
  assert.deepEqual(barsAcross(5), ["P1", "P2", "P3", "P4", "P5", "P6"]);
  assert.deepEqual(barsAcross(45), ["P5", "P6"]);
});

/** The dark spots in a part of an image, as one text to compare. */
async function pictureOf(letter: string): Promise<string> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><rect width="60" height="60" fill="#ffffff"></rect><text x="10" y="45" font-family="DejaVu Sans" font-size="40">${letter}</text></svg>`;
  const { at } = readPng(await paintChart(svg));
  return Array.from({ length: 3_600 }, (_, index) =>
    at(index % 60, Math.floor(index / 60)) < "#808080" ? "x" : " ",
  ).join("");
}

test("letters of the family's languages have pictures of their own", async () => {
  // What the font lacks is drawn as the same empty box.
  const box = await pictureOf("\u4e00");
  assert.equal(await pictureOf("\u4e01"), box);
  const letters = [..."жщюяїєґІ₴€–…"];
  const pictures = await Promise.all(letters.map(pictureOf));
  assert.ok(pictures.every((picture) => picture !== box && picture.includes("x")));
  assert.equal(new Set(pictures).size, letters.length);
});

test("a drawing that cannot be read fails, and the next is painted", async () => {
  await assert.rejects(paintChart("<svg"));
  assert.ok((await paintChart(drawChart(chart([1, 2])))).length > 1_000);
});

// ---- From the request to the image ----

const family = { channel: "telegram", chatId: "-500" } as const;
const wish = { form: "chart", scope: "topic", topic: "food" };

function desk(paint?: ChartPainter): {
  asked: StructureRequest[];
  save: (text: string, chatId?: string) => void;
  make: (words: string, ...answers: Record<string, string>[]) => ReturnType<typeof makeReport>;
} {
  const root = mkdtempSync(join(tmpdir(), "paios-charts-"));
  const memory = createChatMemory(root);
  const people = createPeople(root, { ownerId: "100" });
  const owner = people.identify("100");
  const [grant, ask] = [people.authorize(owner, "reports"), people.authorize(owner, "ask")];
  assert.ok(grant instanceof Grant && ask instanceof Grant);
  const asked: StructureRequest[] = [];
  let next = 1;
  return {
    asked,
    save(text, chatId = family.chatId) {
      memory.save(ChatScope.of({ channel: "telegram", chatId }), {
        messageId: String(next++),
        text,
        sentAt: "2026-12-01T08:00:00.000Z",
        authorId: "100",
        authorName: "Owner",
      });
    },
    make: (words, ...answers) =>
      makeReport(grant, words, {
        remembered: { grant: ask, chat: { memory, scope: ChatScope.of(family) } },
        synthesis: {
          structure: (input) => {
            asked.push(input);
            const answer = answers.shift();
            assert.ok(answer, "the model was asked once more than expected");
            return Promise.resolve(answer);
          },
        },
        timeZone: "Europe/Kyiv",
        ...(paint === undefined ? {} : { paint }),
      }),
  };
}

/** Which note holds the words; notes of one time come in any order. */
function answerFor({ asked }: { asked: StructureRequest[] }, words: string): string {
  return new RegExp(`^(\\d+)\\. .*${words}`, "m").exec(asked[1]?.text ?? "")?.[1] ?? "";
}

test("a chart is made of the numbers of its own chat, and the reply names them", async () => {
  const own = desk();
  own.save("July food 12 300");
  own.save("August food 13 850");
  own.save("Secret food 777", "100");
  const { text, file } = await own.make("chart our food", wish, {
    ...filled,
    values1: "12 300",
    notes1: "1, 2",
    notes2: "1, 2",
    label3: "Made up",
    values3: "777",
    notes3: "1",
  });
  assert.ok(file !== undefined && "base64" in file);
  assert.equal(file.name, "Food.png");
  assert.equal(readPng(Buffer.from(file.base64, "base64")).width, 1_080);
  assert.match(text, /2 points, made from 2 messages/);
  assert.match(text, /left out 1 point:/);
  assert.match(text, /Sources:\n1\. Owner, 2026-12-01, this chat\n {3}\/show /);
  assert.notEqual(answerFor(own, "July food"), "");
  assert.match(own.asked[1]?.text ?? "", /^Request: chart our food$/m);
  assert.doesNotMatch(own.asked[1]?.text ?? "", /777/);
});

test("without enough numbers there is no image, and nothing is painted", async () => {
  const { save, make } = desk(() => Promise.reject(new Error("must not be painted")));
  save("Food was fine");
  const { text, file } = await make("chart our food", wish, {
    ...filled,
    holds: "no",
    values1: "",
    values2: "",
    label1: "",
    label2: "",
  });
  assert.equal(file, undefined);
  assert.match(text, /too few numbers/);
});

test("a chart that cannot be drawn fails as such", async () => {
  const { save, make } = desk(() => Promise.reject(new Error("no library")));
  save("July food 12 300, August food 13 850");
  await assert.rejects(
    make("chart our food", wish, { ...filled, values1: "12 300", notes2: "1" }),
    ChartNotDrawnError,
  );
});
