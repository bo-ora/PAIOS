/**
 * The steps of the guided tour, in order. Every text is fixed: no model writes
 * or reads one. A step shows one ability and names the one thing that ends it.
 */

/**
 * What ends a step: `silent` an unaddressed text of the owner in the tour's
 * chat, `answered` a request of the owner there that was handled, `private` the
 * same in the owner's private chat, `voice` a voice message of the owner in the
 * tour's chat. The `closing` step ends the tour when it is posted.
 */
export type TourStepKind = "silent" | "answered" | "private" | "voice" | "closing";

export type TourStepName =
  | "silent-remembering"
  | "answers-with-sources"
  | "sealed-memory"
  | "summary-of-the-day"
  | "reminders"
  | "voice-messages"
  | "charts"
  | "reports"
  | "closing";

export interface TourStep {
  /** Counted from one; the place in the tour. */
  number: number;
  name: TourStepName;
  /** The ability, as the stories and the step's first line call it. */
  title: string;
  kind: TourStepKind;
  /** The words to write that end the step, without the bot's name. */
  example?: string;
  /** Other words the text shows, which do not end the step. */
  extras: readonly string[];
  /** The message to post. `botName` is the bot's @name; "@" may be left out. */
  text(botName?: string): string;
}

/** What the owner writes to leave a step or the tour. */
export const tourSkipCommand = "/demo next";
export const tourStopCommand = "/demo stop";

const examples = {
  statement: "We agreed to keep the food budget at 600 a month",
  question: "what is our food budget?",
  summary: "summarize today",
  reminder: "remind us in 10 minutes to stretch",
  reminderList: "what reminders do we have?",
  voice: "buy rice and lentils",
  amounts: ["July food 12 300", "August food 13 850"],
  chart: "chart our food spending",
  report: "make a report on our food budget as a timeline",
} as const;

/** A request as the owner writes it in a group: with the bot's name in front. */
function request(botName: string | undefined, words: string): string {
  const name = botName?.trim().replace(/^@/, "") ?? "";
  return name.length === 0 ? `"${words}"` : `"@${name} ${words}"`;
}

const leaving = `To skip this step, reply to me with ${tourSkipCommand}. To end the tour, reply to me with ${tourStopCommand}.`;
const leavingFromHere = `To skip this step, reply to me here with ${tourSkipCommand}. To end the tour, reply to me here with ${tourStopCommand}.`;

function lines(...parts: string[]): string {
  return parts.join("\n\n");
}

/**
 * A step as it is written down here. Its number is its place in the list, and
 * its heading is made from that place, so neither is repeated by hand.
 */
interface TourStepSpec extends Omit<TourStep, "number" | "text"> {
  /** The paragraphs of the message below its heading. */
  body: (botName?: string) => string[];
}

/** How to start the tour in a group: the command has to name the bot there. */
function startCommand(botName: string | undefined): string {
  const name = botName?.trim().replace(/^@/, "") ?? "";
  return name.length === 0
    ? "/demo with my name after it (/demo@ and my name)"
    : `/demo@${name}`;
}

const specs: readonly TourStepSpec[] = [
  {
    name: "silent-remembering",
    title: "silent remembering",
    kind: "silent",
    example: examples.statement,
    extras: [],
    body: (botName) => [
      "I store what is said in this chat and stay silent, so that I can answer from it later.",
      `Try it: write a new message here, not a reply to me and without my name: "${examples.statement}"`,
      "Expect: no answer from me. I store it, and the next step follows by itself.",
      `If nothing happens: group privacy must be off for me in @BotFather (Bot Settings, Group Privacy, Turn off). Then remove me from this group and add me again. Removing me ends the tour, so start it again afterwards: write ${startCommand(botName)} in this group.`,
      leaving,
    ],
  },
  {
    name: "answers-with-sources",
    title: "answers with sources",
    kind: "answered",
    example: examples.question,
    extras: [],
    body: (botName) => [
      "I answer only when you turn to me, and only from what this chat remembers.",
      `Try it: mention me and ask: ${request(botName, examples.question)}`,
      "Expect: an answer that names the message it comes from. With the local model it can take a minute or more.",
      leaving,
    ],
  },
  {
    name: "sealed-memory",
    title: "sealed memory",
    kind: "private",
    example: examples.question,
    extras: [],
    body: () => [
      "I keep a separate memory for every chat. What is said here I do not know in any other chat.",
      `Try it: open the private chat with me (press Start there if you never wrote to me) and write there: "${examples.question}"`,
      "Expect: there I do not know the food budget. The next step comes here, in this group.",
      leavingFromHere,
    ],
  },
  {
    name: "summary-of-the-day",
    title: "the summary of the day",
    kind: "answered",
    example: examples.summary,
    extras: [],
    body: (botName) => [
      "I sum up what was said in this chat today, yesterday, this week or last week.",
      `Try it: mention me and write: ${request(botName, examples.summary)}`,
      "Expect: a short summary of today's messages in this chat.",
      leaving,
    ],
  },
  {
    name: "reminders",
    title: "reminders",
    kind: "answered",
    example: examples.reminder,
    extras: [examples.reminderList],
    body: (botName) => [
      "I write in this chat at the time you name.",
      `Try it: mention me and write: ${request(botName, examples.reminder)}`,
      "Expect: I confirm it now, and the reminder comes here ten minutes later. The tour goes on meanwhile: the next step follows my confirmation.",
      `If you like, also ask ${request(botName, examples.reminderList)} to see the list. That is an extra and not needed.`,
      leaving,
    ],
  },
  {
    name: "voice-messages",
    title: "voice messages",
    kind: "voice",
    extras: [examples.voice],
    body: () => [
      "I take in voice messages as I take in text, on this machine.",
      `Try it: record a voice message here and say, for example: "${examples.voice}"`,
      "Expect: no answer from me. The next step follows when your voice message has arrived.",
      leaving,
    ],
  },
  {
    name: "charts",
    title: "charts",
    kind: "answered",
    example: examples.chart,
    extras: examples.amounts,
    body: (botName) => [
      "I draw a chart from the numbers in this chat's memory.",
      `First write two amounts as plain messages, without my name: "${examples.amounts[0]}" and "${examples.amounts[1]}". I only store them.`,
      `Try it: then mention me and write: ${request(botName, examples.chart)}`,
      "Expect: one image with the chart. Only the request for the chart moves the tour on.",
      leaving,
    ],
  },
  {
    name: "reports",
    title: "reports",
    kind: "answered",
    example: examples.report,
    extras: [],
    body: (botName) => [
      "I make a report from this chat's memory, with its sources.",
      `Try it: mention me and write: ${request(botName, examples.report)}`,
      "Expect: one HTML file that opens without a network connection.",
      leaving,
    ],
  },
  {
    name: "closing",
    title: "the end of the tour",
    kind: "closing",
    extras: [],
    body: () => [
      "The tour is over. From now on I am a silent observer here again: I store what is said and answer only when you turn to me.",
      "These need setup before they work: calendar, email, the morning brief, web search, history import, profiles and the choice of model (/model). HOW_TO_USE.md says how to set each one up.",
      "/help lists everything I do. /demo starts the tour again.",
    ],
  },
];

/** The steps that show an ability; the closing message is not counted as one. */
export const shownTourSteps = specs.filter(
  ({ kind }) => kind !== "closing",
).length;

export const tourSteps: readonly TourStep[] = specs.map(
  ({ body, ...spec }, index) => {
    const number = index + 1;
    const heading =
      spec.kind === "closing"
        ? []
        : [
            `Tour, step ${String(number)} of ${String(shownTourSteps)}: ${spec.title}.`,
          ];
    return {
      ...spec,
      number,
      text: (botName) => lines(...heading, ...body(botName)),
    };
  },
);

export const lastTourStep = tourSteps.length;

/** The step with that number, if the tour has one. */
export function findTourStep(number: number): TourStep | undefined {
  return tourSteps[number - 1];
}

/**
 * The step with that number. The store ends a tour whose number has no step
 * before anybody asks, so a number from the store always has one.
 */
export function tourStep(number: number): TourStep {
  const step = findTourStep(number);
  if (step === undefined) {
    throw new Error("The tour has no such step.");
  }
  return step;
}

export function tourStepNamed(name: TourStepName): TourStep {
  return tourStep(tourSteps.findIndex((step) => step.name === name) + 1);
}
