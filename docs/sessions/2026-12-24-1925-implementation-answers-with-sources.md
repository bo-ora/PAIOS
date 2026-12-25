# Session: Implementation — Answers with Sources

Date: 2026-12-24
Role: implementation
Status: completed

## Objective

Build chunk 3 of the Phase 9 plan, "Answers with sources". Done when its 4
scenarios pass without their `@wip` tag and the chunk's extra conditions hold.

## Outcome

An answer lists the messages it comes from with author, date, and chat, oldest
first. The model also reads the messages around each search hit, so an answer
can combine messages that share no word. A chat can be summarized for today,
yesterday, this week, or last week, in the configured time zone; the reply says
how many messages were left out.

## Artifacts

- `src/paios/time-zone.ts`, `src/paios/telegram/period.ts`,
  `src/paios/telegram/sources.ts` (new)
- `src/paios/knowledge/chat-memory.ts`: `neighbours` and `between`
- `src/paios/telegram/`: `ask.ts`, `assistant.ts`, `intent.ts`, `config.ts`,
  `doctor.ts`; `src/paios/synthesis/`; `src/paios/cli.ts`
- `tests/paios/sourced-answers.test.ts`, `time-zone.test.ts` (new), the memory
  contract, and `tests/assistant/`
- `HOW_TO_USE.md`, `.env.example`, `docs/operations/`

## Decisions

Recorded under "Decisions" in `docs/plans/telegram-assistant-build.md`, marked
with chunk 3. ADR-0009 §2 and §7 govern them.

## Verification

- `npm test`: 366 of 366.
- `npm run lint`, `npm run typecheck`, `npm run lint:features`, Python tests,
  repository validation, and `git diff --check` pass.
- Of 18 deliberate breaks in copies of the repository, 16 turned tests red. One
  of the other two showed a missing check in the memory contract, which was
  added; the last has no visible effect. The plan has the details.

## Blockers and Open Questions

No blockers. Nothing was run against a real model: the build may not call one.
How well the local model cites sources and how fast it is with the larger
context window are open; the plan lists the live checks.

## Process Audit

- The context was compacted once during the round.
- The new unit tests first failed at compile time, so their assertions were not
  seen failing. The deliberate breaks were added for this.

## Follow-up

- Owner: set `PAIOS_TIME_ZONE` and run the live checks in the plan.
- Next round: chunk 4, "People, permissions, request interpreter". Start with
  the notes at the end of the plan's round log.
