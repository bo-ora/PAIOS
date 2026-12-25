import type { ObjectSchema } from "../synthesis/schema.js";
import { isDate } from "../time-zone.js";

/**
 * What a report says, apart from how it looks (ADR-0009 §10). A model fills in
 * the texts; the ids of the sources are put in by code, from the numbers of the
 * notes that the model was given.
 */

export const reportForms = ["overview", "timeline", "slides", "report"] as const;
export type ReportForm = (typeof reportForms)[number];

export interface ReportSection {
  heading: string;
  /** One point on a line. */
  details: string;
  /** `YYYY-MM-DD` */
  date?: string;
  /** Never empty. */
  sourceIds: string[];
}

export interface ReportSpec {
  form: ReportForm;
  title: string;
  /** One or two sentences; may be empty. */
  overview: string;
  /** Never empty. */
  sections: ReportSection[];
}

export const maxSections = 8;

const slots = Array.from({ length: maxSections }, (_, index) => index + 1);

/** The form a model fills in. A list is written as numbered fields. */
export const reportSchema: ObjectSchema = {
  type: "object",
  properties: {
    holds: { type: "string", enum: ["yes", "no"] },
    title: { type: "string" },
    overview: { type: "string" },
    ...Object.fromEntries(
      slots.flatMap((slot) =>
        ["heading", "details", "date", "notes"].map((name) => [
          `${name}${slot}`,
          { type: "string" as const },
        ]),
      ),
    ),
  },
  required: ["holds", "title"],
  additionalProperties: false,
};

/**
 * The report in a filled-in form. `noteIds` holds the ids of the notes by the
 * number the model saw. A part that names none of them is left out; undefined
 * when no part is left.
 */
export function readReportSpec(
  form: ReportForm,
  filled: Readonly<Record<string, string>>,
  noteIds: ReadonlyMap<string, string>,
): ReportSpec | undefined {
  if (filled.holds !== "yes") {
    return undefined;
  }
  const read = (name: string): string => filled[name]?.trim() ?? "";
  const sections = slots.flatMap((slot): ReportSection[] => {
    const heading = read(`heading${slot}`);
    const date = read(`date${slot}`);
    const numbers = read(`notes${slot}`).match(/\d+/g) ?? [];
    const sourceIds = [...new Set(numbers)]
      .map((number) => noteIds.get(number))
      .filter((id) => id !== undefined);
    return heading === "" || sourceIds.length === 0
      ? []
      : [
          {
            heading,
            details: read(`details${slot}`),
            ...(isDate(date) ? { date } : {}),
            sourceIds,
          },
        ];
  });
  return sections.length === 0
    ? undefined
    : { form, title: read("title") || "Report", overview: read("overview"), sections };
}
