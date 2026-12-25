/**
 * Finds the numbers people write in a chat: "12 300", "1,200.50", "12.3k",
 * "15 тис". Some can be read in more than one way, as "on May 12 300 for food";
 * then every reading is given.
 */

export interface WrittenNumber {
  value: number;
  /** Where it is in the text. */
  start: number;
  end: number;
}

/** Longer ones are the numbers of cards and phones, not amounts. */
const maxValue = 1e12;

/** Without the noise of adding up decimal fractions. */
export const tidy = (value: number): number => Number(value.toPrecision(12));

const space = "[ \\u00a0\\u202f'’]";
/** Digits with whatever may stand between the digits of one number. */
const runs = new RegExp(`\\d+(?:[.,]\\d+)*(?:${space}\\d+(?:[.,]\\d+)*)*`, "gu");
const dateOrTime = /\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}(?::\d{2})?/gu;
const million = /^\s?(?:mln|million|млн|мільйон|миллион)/iu;
const thousand = /^\s?(?:(?:k|к)(?!\p{L})|thousand|тис(?!\p{L})|тисяч|тыс(?!\p{L})|тысяч)/iu;

/** The first group of digits of a grouped number; "0,750" is a decimal. */
const firstGroup = "[1-9]\\d{0,2}";
const grouping = new RegExp(
  `^${firstGroup}(?:([.,])\\d{3}(?:\\1\\d{3})*)(?:(?!\\1)[.,]\\d+)?$`,
);
const beforeSpace = new RegExp(`^${firstGroup}$`);

/** What digits with points and commas, but without spaces, can stand for. */
function plainValues(written: string): number[] {
  if (/^\d+$/.test(written)) {
    return [Number(written)];
  }
  const grouped = grouping.exec(written);
  const values: number[] = [];
  if (grouped !== null) {
    const whole = written.replaceAll(grouped[1] ?? "", "");
    values.push(Number(whole.replace(",", ".")));
  }
  if (/^\d+[.,]\d+$/.test(written)) {
    values.push(Number(written.replace(",", ".")));
  }
  return values;
}

/** The readings of neighbouring pieces as one number, such as "12", "300,50". */
function joinedValues(pieces: readonly string[]): number[] {
  const [first = "", ...rest] = pieces;
  if (rest.length === 0) {
    return plainValues(first);
  }
  const isGrouped =
    beforeSpace.test(first) &&
    rest.every((piece, index) =>
      index === rest.length - 1
        ? /^\d{3}(?:[.,]\d+)?$/.test(piece)
        : /^\d{3}$/.test(piece),
    );
  return isGrouped ? [Number(pieces.join("").replace(",", "."))] : [];
}

/** Every reading of every number in the text, the longest of a place first. */
export function readNumbers(text: string): WrittenNumber[] {
  const readable = text.replace(dateOrTime, (found) => "·".repeat(found.length));
  return [...readable.matchAll(runs)].flatMap((run) => {
    const from = run.index;
    const pieces = [...run[0].matchAll(/[\d.,]+/g)].map((piece) => ({
      text: piece[0],
      start: from + piece.index,
      end: from + piece.index + piece[0].length,
    }));
    const after = readable.slice(from + run[0].length);
    const factor = million.test(after) ? 1e6 : thousand.test(after) ? 1e3 : 1;
    const sign = /(?:^|[\s(])([-−])$/u.exec(readable.slice(0, from))?.[1];

    const found: WrittenNumber[] = [];
    for (let length = pieces.length; length > 0; length -= 1) {
      for (let first = 0; first + length <= pieces.length; first += 1) {
        const taken = pieces.slice(first, first + length);
        const isLast = first + length === pieces.length;
        const start = taken[0]?.start ?? from;
        const end = taken.at(-1)?.end ?? from;
        for (const plain of joinedValues(taken.map((piece) => piece.text))) {
          const value = tidy(isLast ? plain * factor : plain);
          const signed =
            first > 0 || sign === undefined
              ? [value]
              : // A hyphen before a number may be a dash as well.
                sign === "-"
                ? [-value, value]
                : [-value];
          found.push(
            ...signed
              .filter((one) => Math.abs(one) < maxValue)
              .map((one) => ({ value: one, start, end })),
          );
        }
      }
    }
    return found;
  });
}

/**
 * Finds numbers a model has copied in the texts it copied them from. Each place
 * serves once. Undefined when one of them is in none of the texts.
 */
export function findCopied(
  copied: readonly string[],
  texts: readonly string[],
): number[] | undefined {
  const free = texts.map((text) => ({ numbers: readNumbers(text) }));
  const found: number[] = [];
  for (const written of copied) {
    const readings = readNumbers(written);
    const longest = Math.max(...readings.map(({ start, end }) => end - start));
    const wanted = readings.filter(({ start, end }) => end - start === longest);
    const hit = wanted
      .flatMap(({ value }) =>
        free.map((text) => ({
          text,
          place: text.numbers.find((one) => one.value === value),
        })),
      )
      .find(({ place }) => place !== undefined);
    if (hit?.place === undefined) {
      return undefined;
    }
    const { value, start, end } = hit.place;
    hit.text.numbers = hit.text.numbers.filter(
      (one) => one.end <= start || one.start >= end,
    );
    found.push(value);
  }
  return found;
}
