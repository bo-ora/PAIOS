/** Where a text of more than `limit` units is best cut. */
function cutPoint(text: string, limit: number): number {
  // A break right behind the limit still ends a part of full length.
  const window = text.slice(0, limit + 1);
  for (const separator of ["\n", " "]) {
    const index = window.lastIndexOf(separator);
    if (index > 0 && window.slice(0, index).trim().length > 0) {
      return index;
    }
  }
  // Not between the two halves of one character.
  const last = text.charCodeAt(limit - 1);
  const isFirstHalf = last >= 0xd800 && last <= 0xdbff;
  return isFirstHalf && limit > 1 ? limit - 1 : limit;
}

/**
 * The parts to send for a text the provider would refuse as too long. Same
 * text, same parts: a reply interrupted between two parts goes on from there.
 */
export function splitReply(text: string, limit: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const cut = cutPoint(rest, limit);
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  return rest.length > 0 || parts.length === 0 ? [...parts, rest] : parts;
}
