import {
  Grant,
  type Capability,
  type People,
  type Person,
} from "../people/people.js";
import type { PersonMention } from "../telegram/messaging.js";
import { normalizeWords, word } from "./when.js";

/**
 * Changes what a person may do, on the owner's word (ADR-0009 §4). No model
 * takes part: a misreading would hand out rights. Every word of the message
 * must be one that is known here, so "until Friday", "not", or a second name
 * leads to a question and never to a wider change than was asked for.
 */

/** Longer names first, since each is cut out of the message when found. */
const capabilityWords: readonly [Capability, RegExp][] = [
  [
    "web search",
    word(
      "web search|(?:search|searching) (?:the )?(?:web|internet)|пошук\\p{L}* в (?:інтернеті|мережі)|веб-?пошук",
    ),
  ],
  ["calendar", word("calendar(?: events?)?|календар\\p{L}*")],
  ["reminders", word("reminders?|нагадування|нагадувань")],
  ["reports", word("reports?|звіт\\p{L}*")],
  ["email", word("e-?mails?|gmail|пошт[аиіу]")],
  ["import", word("imports?|імпорт\\p{L}*")],
  ["ask", word("ask(?:ing)?(?: questions)?|питати|запитувати")],
];
const managing = word("manage permissions|керува\\p{L}* дозвол\\p{L}*");

const allowWords = word(
  "allow|let|permit|grant|give|enable|дозволь|дозволити|дозволяю|дай|надай|увімкни",
);
const refuseWords = word(
  "refuse|forbid|deny|revoke|remove|disable|disallow|withdraw|take away|заборони|забороняю|заборонити|забери|відклич|вимкни|прибери",
);
/** The person whose message the owner replies to. */
const repliedPerson = word(
  "him|her|them|this (?:person|guest)|йому|їй|їм|цій людині|цьому гостю",
);
/** Words that change nothing about what is asked. */
const fillers = new Set(
  "a an the my our please for to from of and also use using set add access permission permissions be able будь ласка і й та для до в у мою моїй моєму доступ користуватися використовувати".split(
    " ",
  ),
);

export interface PermissionRequest {
  /** What the owner wrote to the bot. */
  words: string;
  /** Somebody else's words, which the owner only passed on. */
  isForwarded: boolean;
  /** Whom the words name in a way that carries their id. */
  mentions?: readonly PersonMention[];
  /** Whose message the owner replies to. */
  repliedToId?: string | undefined;
}

export function handlePermissions(
  grant: Grant<"manage permissions">,
  { words, isForwarded, mentions = [], repliedToId }: PermissionRequest,
  people: People,
): string {
  Grant.require(grant, "manage permissions");
  if (isForwarded) {
    return "Nothing changed: a forwarded message changes no permissions. Please write it yourself.";
  }
  const list = (person: Person): string =>
    `${person.name} may: ${people.capabilitiesOf(person).join(", ") || "nothing"}.`;

  const named = new Map<string, Person>();
  let unnamed = words;
  for (const { id, text } of mentions) {
    unnamed = unnamed.replace(text, () => " ");
    named.set(id, people.identify(id));
  }
  let rest = normalizeWords(unnamed).replace(/[\p{L}\p{M}\p{N}_'-]+/gu, (token) => {
    const person = people.named(token);
    if (person === undefined) {
      return token;
    }
    named.set(person.id, person);
    return " ";
  });
  /** Cuts every match out of what is left and tells whether there was one. */
  const takeOut = (pattern: RegExp): boolean => {
    const before = rest;
    rest = rest.replace(pattern, " ");
    return rest !== before;
  };
  if (
    repliedToId !== undefined &&
    (takeOut(repliedPerson) || named.size === 0)
  ) {
    named.set(repliedToId, people.identify(repliedToId));
  }
  const [person, ...others] = named.values();
  if (takeOut(managing)) {
    return "Nothing changed: only the owner can manage permissions.";
  }
  const isAllowed = takeOut(allowWords);
  const isRefused = takeOut(refuseWords);
  const meant = capabilityWords
    .filter(([, pattern]) => takeOut(pattern))
    .map(([capability]) => capability);

  if (person !== undefined && others.length === 0 && !isAllowed && !isRefused) {
    return `Nothing changed. ${list(person)}`;
  }
  const unknown = (rest.match(/[^\s.,!:;]+/gu) ?? []).some(
    (token) => !fillers.has(token),
  );
  if (
    person === undefined ||
    others.length > 0 ||
    isAllowed === isRefused ||
    meant.length === 0 ||
    unknown
  ) {
    return "Nothing changed: I did not understand every word. Name one person by the alias in the settings, or reply to a message of that person, and say what to allow or forbid, such as: allow calendar and reminders for wife. There are: ask, web search, calendar, reminders, reports, email, import.";
  }
  if (person.role === "owner") {
    return `Nothing changed: the owner's permissions are fixed. ${list(person)}`;
  }
  const before = people.capabilitiesOf(person);
  people.change(grant, person, isAllowed ? { allow: meant } : { refuse: meant });
  const isChanged = meant.some(
    (capability) => before.includes(capability) !== isAllowed,
  );
  return `${isChanged ? "Changed." : "Nothing to change."} ${list(person)}`;
}
