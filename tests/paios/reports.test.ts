import * as assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  ChatScope,
  createChatMemory,
  type ChatMemory,
} from "../../src/paios/knowledge/chat-memory.js";
import { createPeople, Grant, MissingGrantError } from "../../src/paios/people/people.js";
import { makeReport, maxReportCharacters } from "../../src/paios/reports/make-report.js";
import { renderReport, type ReportSource } from "../../src/paios/reports/report-page.js";
import {
  maxSections,
  readReportSpec,
  reportForms,
  type ReportSection,
  type ReportSpec,
} from "../../src/paios/reports/report-spec.js";
import type { StructureRequest } from "../../src/paios/synthesis/provider.js";
import {
  classed,
  elementsIn,
  formOf,
  heightOf,
  leaksOf,
  phone,
  readPage,
  sectionsOf,
  textIn,
  type PageElement,
} from "./report-page.js";

const twoScreens = 2 * phone.height;

function section(heading: string, more: Partial<ReportSection> = {}): ReportSection {
  return { heading, details: `about ${heading}`, sourceIds: ["m1"], ...more };
}

function spec(more: Partial<ReportSpec> = {}): ReportSpec {
  return {
    form: "report",
    title: "Lyon",
    overview: "Four days in July.",
    sections: [section("Flight"), section("Hotel")],
    ...more,
  };
}

const sources: ReportSource[] = [
  { id: "m1", label: "Owner, 2026-12-01, this chat", text: "We fly on 3 July" },
  { id: "m2", label: "Wife, 2026-12-02, this chat", text: "Hotel Bellecour" },
];

const render = (more: Partial<ReportSpec> = {}, from = sources): PageElement =>
  readPage(renderReport(spec(more), from).content);

const headings = (page: PageElement): string[] => classed(page, "heading").map(textIn);

const openIn = (page: PageElement): boolean[] =>
  sectionsOf(page).map(({ attributes }) => attributes.has("open"));

// ---- The page ----

for (const form of reportForms) {
  test(`a ${form} is a page of its own form that loads nothing and runs nothing`, () => {
    const page = render({ form });
    assert.equal(formOf(page), form);
    assert.deepEqual(leaksOf(page), []);
    assert.deepEqual(headings(page), ["Flight", "Hotel"]);
    const text = textIn(page);
    for (const part of ["Lyon", "Four days in July.", "about Flight", "about Hotel"]) {
      assert.ok(text.includes(part), part);
    }
  });

  test(`a ${form} shows markup from a chat as the text it is`, () => {
    const hostile = [
      `</style><script>alert(1)</script>`,
      `</details></section></body><img src=x onerror="alert(1)">`,
      `"><svg onload='alert(1)'>&lt;b&gt; & <!-- -->`,
    ];
    const [one = "", two = "", three = ""] = hostile;
    const file = renderReport(
      spec({
        form,
        title: one,
        overview: two,
        sections: [section(three, { details: `${one}\n${two}` })],
      }),
      [{ id: "m1", label: three, text: one }],
    );
    const page = readPage(file.content);
    assert.deepEqual(leaksOf(page), []);
    assert.equal(sectionsOf(page).length, 1);
    assert.ok(classed(page, "body").map(textIn).join("").includes(two));
    assert.equal(classed(page, "quote").map(textIn).join(""), one);
    assert.match(file.name, /^[\p{L}\p{N}-]+\.html$/u);
  });

  test(`a ${form} opens within two screens, whatever is in it`, () => {
    for (const word of ["i", "Щука ", "WWWW ", "👨‍👩‍👧 ", "довге-слово-без-пробілів"]) {
      const long = word.repeat(1_000 / word.length).slice(0, 1_000);
      const page = render({
        form,
        title: long,
        overview: long,
        sections: Array.from({ length: maxSections }, () =>
          section(long, { details: long, date: "2027-07-03" }),
        ),
      });
      assert.equal(sectionsOf(page).length, maxSections);
      assert.ok(heightOf(page) <= twoScreens, `${word}: ${heightOf(page)}`);
    }
  });
}

test("a short report opens unfolded, an overview folded", () => {
  assert.deepEqual(openIn(render()), [true, true]);
  assert.deepEqual(openIn(render({ form: "timeline" })), [true, true]);
  assert.deepEqual(openIn(render({ form: "overview" })), [false, false]);
});

test("a long report unfolds from the top as far as two screens go", () => {
  const details = "We stay until lunch and then walk on. ".repeat(24);
  const page = render({
    sections: Array.from({ length: maxSections }, (_, index) =>
      section(`Part ${index + 1}`, { details }),
    ),
  });
  const open = openIn(page);
  assert.equal(open[0], true);
  assert.equal(open.at(-1), false);
  assert.deepEqual(open, [...open].sort((one, other) => Number(other) - Number(one)));
  assert.ok(heightOf(page) <= twoScreens);
});

test("a timeline runs by date, and what has none comes last", () => {
  const page = render({
    form: "timeline",
    sections: [
      section("someday"),
      section("later", { date: "2027-07-05" }),
      section("first", { date: "2027-07-03" }),
    ],
  });
  assert.deepEqual(headings(page), ["first", "later", "someday"]);
  assert.deepEqual(
    elementsIn(page).filter(({ tag }) => tag === "time").map((time) => time.attributes.get("datetime")),
    ["2027-07-03", "2027-07-05"],
  );
});

test("sources are numbered, and each part names its own", () => {
  const page = render({
    sections: [section("Flight"), section("Hotel", { sourceIds: ["m2", "m1"] })],
  });
  assert.deepEqual(
    classed(page, "source").map((source) => classed(source, "label").map(textIn).join("")),
    ["1. Owner, 2026-12-01, this chat", "2. Wife, 2026-12-02, this chat"],
  );
  assert.deepEqual(classed(page, "refs").map(textIn), ["Source 1", "Sources 1, 2"]);
});

test("a file is named after its report in any script", () => {
  const name = (title: string): string => renderReport(spec({ title }), sources).name;
  assert.equal(name("Поїздка до Ліона: план"), "Поїздка-до-Ліона-план.html");
  assert.equal(name("../../etc/passwd"), "etc-passwd.html");
  assert.equal(name("🎉"), "report.html");
  assert.ok(name("x".repeat(500)).length <= 70);
});

test("text direction marks and control characters do not reach the page", () => {
  const { content } = renderReport(spec({ title: "a\u202eb\u0000c" }), sources);
  assert.ok(!content.includes("\u202e") && !content.includes("\u0000"));
});

// ---- What the model wrote ----

const known = new Map([
  ["1", "m1"],
  ["2", "m2"],
]);
const written = {
  holds: "yes",
  title: "Lyon",
  overview: "Four days.",
  heading1: "Flight",
  details1: "At 09:30",
  notes1: "1, 2",
  date1: "2027-07-03",
};

test("a written report becomes a spec with the ids of its notes", () => {
  assert.deepEqual(readReportSpec("timeline", written, known), {
    form: "timeline",
    title: "Lyon",
    overview: "Four days.",
    sections: [
      { heading: "Flight", details: "At 09:30", date: "2027-07-03", sourceIds: ["m1", "m2"] },
    ],
  });
});

test("a part without a note that was given is left out", () => {
  const read = readReportSpec(
    "report",
    { ...written, notes1: "7, 2", heading2: "Made up", details2: "x", notes2: "9", heading3: "No note" },
    known,
  );
  assert.deepEqual(
    read?.sections.map(({ heading, sourceIds }) => [heading, sourceIds]),
    [["Flight", ["m2"]]],
  );
});

test("nothing traceable is no report", () => {
  assert.equal(readReportSpec("report", { ...written, notes1: "none" }, known), undefined);
  assert.equal(readReportSpec("report", { ...written, heading1: " " }, known), undefined);
  assert.equal(readReportSpec("report", { ...written, holds: "no" }, known), undefined);
});

test("a date that is none is dropped, and an empty title replaced", () => {
  for (const date1 of ["2027-02-30", "July", "2027-7-3", ""]) {
    const read = readReportSpec("report", { ...written, date1, title: "" }, known);
    assert.equal(read?.sections[0]?.date, undefined);
    assert.equal(read?.title, "Report");
  }
});

// ---- From the request to the file ----

const family = { channel: "telegram", chatId: "-500" } as const;
const owner = "100";

interface Desk {
  memory: ChatMemory;
  grant: Grant<"reports">;
  ask: Grant<"ask">;
  asked: StructureRequest[];
  save: (text: string, chatId?: string, sentAt?: string) => void;
  make: (words: string, ...answers: Record<string, string>[]) => ReturnType<typeof makeReport>;
}

function desk(): Desk {
  const root = mkdtempSync(join(tmpdir(), "paios-reports-"));
  const memory = createChatMemory(root);
  const people = createPeople(root, { ownerId: owner });
  const grant = people.authorize(people.identify(owner), "reports");
  const ask = people.authorize(people.identify(owner), "ask");
  assert.ok(grant instanceof Grant && ask instanceof Grant);
  const asked: StructureRequest[] = [];
  let next = 1;
  return {
    memory,
    grant,
    ask,
    asked,
    save(text, chatId = family.chatId, sentAt = "2026-12-01T08:00:00.000Z") {
      const messageId = String(next++);
      const scope = ChatScope.of({ channel: "telegram", chatId });
      memory.save(scope, { messageId, text, sentAt, authorId: owner, authorName: "Owner" });
    },
    make(words, ...answers) {
      return makeReport(grant, words, {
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
      });
    },
  };
}

const lyon = { form: "timeline", scope: "topic", topic: "the Lyon trip" };
const everything = { form: "report", scope: "everything" };

test("a report is made from what the chat holds on the topic", async () => {
  const { save, make, asked } = desk();
  save("For Lyon we fly on 3 July");
  save("Surprise watch, before Lyon", "100");
  save("The boiler is fixed");
  const { text, file } = await make("show the Lyon trip as a timeline", lyon, {
    ...written,
    notes1: "1",
  });
  assert.ok(file !== undefined && "content" in file);
  const page = readPage(file.content);
  assert.equal(formOf(page), "timeline");
  assert.deepEqual(classed(page, "quote").map(textIn), ["For Lyon we fly on 3 July"]);
  assert.match(text, /Lyon/);
  assert.match(text, /1 message/);
  const notes = asked[1]?.text ?? "";
  assert.match(notes, /^1\. \[2026-12-01, Tuesday\] Owner: For Lyon we fly on 3 July$/m);
  assert.doesNotMatch(notes, /watch/);
});

test("when the chat holds nothing, no model is asked to write", async () => {
  const { save, make, asked } = desk();
  save("The boiler is fixed");
  const { text, file } = await make("a report on the Lyon trip", lyon);
  assert.equal(file, undefined);
  assert.equal(text, "I couldn't find anything about that in this chat's memory.");
  assert.equal(asked.length, 1);
});

test("notes that only share a word with the topic make no report", async () => {
  const { save, make } = desk();
  save("The trip to the dentist took an hour");
  const { text, file } = await make("a report on the Lyon trip", lyon, { holds: "no", title: "" });
  assert.equal(file, undefined);
  assert.match(text, /couldn't find anything/);
});

test("a report that names no real note is not sent", async () => {
  const { save, make } = desk();
  save("For Lyon we fly on 3 July");
  const { text, file } = await make("a report on the Lyon trip", lyon, { ...written, notes1: "44" });
  assert.equal(file, undefined);
  assert.match(text, /could not trace/);
});

test("a topic the person did not name is not used", async () => {
  const { save, make } = desk();
  save("For Lyon we fly on 3 July");
  // Messages next to a found one come along, so the boiler stands further off.
  save("Good morning");
  save("Good night");
  save("The boiler is fixed");
  const { file } = await make(
    "a report on Lyon",
    { ...lyon, topic: "boiler" },
    { ...written, notes1: "1, 2, 3, 4" },
  );
  assert.ok(file !== undefined && "content" in file);
  assert.deepEqual(classed(readPage(file.content), "quote").map(textIn), [
    "For Lyon we fly on 3 July",
    "Good morning",
    "Good night",
  ]);
});

test("a report on everything reads the newest that fits, and says what it left out", async () => {
  const { save, make, asked } = desk();
  for (let index = 1; index <= 60; index += 1) {
    const day = `2026-11-${String(1 + Math.floor(index / 3)).padStart(2, "0")}`;
    save(`idea ${index} ${"x".repeat(400)}`, family.chatId, `${day}T08:00:${String(index % 60).padStart(2, "0")}.000Z`);
  }
  const { text } = await make("a report on everything", everything, { ...written, notes1: "1" });
  const notes = asked[1]?.text ?? "";
  assert.ok(notes.length <= maxReportCharacters);
  assert.match(notes, /idea 60 /);
  assert.doesNotMatch(notes, /idea 1 /);
  assert.match(text, /\(\d+ of 60 messages did not fit and are left out\.\)/);
});

test("a message too long for a report is left out whole, and the reply says so", async () => {
  const { save, make, asked } = desk();
  save(`Lyon ${"long ".repeat(10_000)}`);
  save("Lyon by train");
  const { text } = await make("a report on the Lyon trip", lyon, written);
  const notes = asked[1]?.text ?? "";
  assert.ok(notes.length <= maxReportCharacters);
  assert.match(notes, /Lyon by train/);
  assert.doesNotMatch(notes, /long long/);
  assert.match(text, /\(1 of 2 messages did not fit and are left out\.\)/);
});

test("a message is read to its end", async () => {
  const { save, make, asked } = desk();
  save(`Lyon ${"by train ".repeat(300)}at noon`);
  const { text } = await make("a report on the Lyon trip", lyon, { ...written, notes1: "1" });
  assert.match(asked[1]?.text ?? "", /by train at noon/);
  assert.doesNotMatch(text, /left out/);
});

test("the source list quotes a long message to its end", async () => {
  const { save, make } = desk();
  const said = `Lyon ${"by train ".repeat(220)}for 4711 euros`;
  save(said);
  const { file } = await make("a report on the Lyon trip", lyon, {
    ...written, details1: "It costs 4711 euros", notes1: "1",
  });
  assert.ok(file !== undefined && "content" in file);
  assert.deepEqual(classed(readPage(file.content), "quote").map(textIn), [said]);
});

test("there is no report when nothing on the subject fits", async () => {
  for (const wish of [lyon, everything]) {
    const { save, make, asked } = desk();
    save(`Lyon ${"long ".repeat(10_000)}`);
    const { text } = await make("a report on the Lyon trip", wish);
    assert.equal(text, "What I found on that is too long for one report.");
    assert.equal(asked.length, 1);
  }
});

test("the model is told that a tree is an overview", async () => {
  const { save, make, asked } = desk();
  save("Lyon by train");
  await make("the Lyon trip as a tree", { ...lyon, form: "overview" }, written);
  assert.match(asked[0]?.instructions ?? "", /'overview' for [^']*\btree\b/);
});

test("a report needs its own permission and the one to ask the chat's memory", async () => {
  const { memory, grant, ask } = desk();
  const people = createPeople(mkdtempSync(join(tmpdir(), "paios-reports-")), { ownerId: owner });
  const other = people.authorize(people.identify(owner), "calendar");
  const attempt = (report: unknown, reading: unknown): Promise<unknown> =>
    makeReport(report as Grant<"reports">, "a report", {
      remembered: {
        grant: reading as Grant<"ask">,
        chat: { memory, scope: ChatScope.of(family) },
      },
      synthesis: { structure: () => Promise.reject(new Error("must not be asked")) },
      timeZone: "UTC",
    });
  await assert.rejects(attempt(other, ask), MissingGrantError);
  await assert.rejects(attempt(grant, other), MissingGrantError);
});
