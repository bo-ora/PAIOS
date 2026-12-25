# Session: Implementation — People, Permissions, Request Interpreter

Date: 2026-12-24
Role: implementation
Status: completed

## Objective

Build chunk 4 of the Phase 9 plan, "People, permissions, request interpreter".
Done when its 6 scenarios pass without their `@wip` tag and the chunk's extra
conditions hold.

## Outcome

The bot knows a person by Telegram user id. The owner may do everything;
everyone else starts with asking, web search, and reports. The local model
reads what a message asks for and can answer only with one item of a closed
list. Code checks that output, then the permission, and only then runs a tool.
If the model is unavailable, the bot says so and does nothing else.

Tools that are not built yet answer that they are not available. The owner
cannot change permissions from a chat yet; that comes with chunk 8.

## Artifacts

- `src/paios/people/people.ts`, `src/paios/synthesis/schema.ts`,
  `src/paios/telegram/requests.ts`, `src/paios/telegram/memory-tools.ts` (new)
- `src/paios/telegram/`: `assistant.ts`, `intent.ts`, `config.ts`, `doctor.ts`,
  `period.ts`; `src/paios/synthesis/`; `src/paios/knowledge/`;
  `src/paios/cli.ts`
- `tests/paios/`: `people.test.ts`, `requests.test.ts`,
  `structured-output.test.ts` and its contract (new); `tests/assistant/`
- `HOW_TO_USE.md`, `.env.example`, `docs/operations/credentials.md`,
  `docs/TECH_DEBT.md` (TD-009 updated, TD-011 new)

## Decisions

Recorded under "Decisions" in `docs/plans/telegram-assistant-build.md`, marked
with chunk 4. ADR-0009 §3 to §6 govern them.

## Verification

- `npm test`: 415 of 415.
- `npm run lint`, `npm run typecheck`, `npm run lint:features`, Python tests,
  repository validation, and `git diff --check` pass.
- Of 14 deliberate breaks in copies of the repository, 13 turned tests red. The
  last showed a missing test, which was added; the break now turns it red.

## Blockers and Open Questions

No blockers. Nothing was run against a real model: the build may not call one.
How well the local model reads requests in English and Ukrainian, and how much
time the extra call takes, are open; the plan lists the live checks.

## Process Audit

- The context was compacted once during the round.
- One new test rested on a wrong assumption about repeated messages. It was
  corrected together with the code written for it.

## Follow-up

- Owner: set `TELEGRAM_TRUSTED_PEOPLE` if wanted, and run the live checks in the
  plan.
- Next round: chunk 5, "Nothing gets lost". Start with the notes at the end of
  the plan's round log.
