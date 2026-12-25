# Session: Implementation — Scheduler and Reminders

Date: 2026-12-24
Role: implementation
Status: completed

## Objective

Build chunk 7 of the Phase 9 plan, "Scheduler and reminders". Done when its 3
scenarios pass without their `@wip` tag and failure paths are tested.

## Outcome

A permitted person can set, list, and cancel reminders in a chat, in their own
words. The assistant delivers them in the same chat and topic by a timer of its
own. A reminder that came due while the system was off is sent at the next start
and says when it was due.

The model only names the words of the message. Code checks that they were said,
computes the time, and asks when the day or time is missing, unclear, or past.

## Artifacts

- `src/paios/actions/`: `reminders.ts`, `when.ts` (new)
- `src/paios/scheduler/`: `clock.ts`, `reminders.ts`, `scheduler.ts` (new)
- `src/paios/telegram/`: `assistant.ts`, `chat-registry.ts`, `requests.ts`
- `src/paios/knowledge/database.ts` (table `reminders`),
  `src/paios/synthesis/schema.ts` (free text), `src/paios/time-zone.ts`
- `tests/paios/`: `when.test.ts`, `scheduler.test.ts`, `reminder-tool.test.ts`,
  `clock-contract.ts` (new); `nothing-lost.test.ts`, `requests.test.ts`, and
  others; `tests/assistant/`
- `HOW_TO_USE.md`, `docs/TECH_DEBT.md` (TD-011). No new setting or dependency.

## Decisions

Recorded under "Decisions" in `docs/plans/telegram-assistant-build.md`, marked
with chunk 7. ADR-0009 §5 and §7 govern them.

## Verification

- `npm test`: 605 of 605.
- `npm run lint`, `npm run typecheck`, `npm run lint:features`, Python tests,
  repository validation, and `git diff --check` pass.
- 13 deliberate breaks in copies of the compiled code each turned tests red or
  made them hang.

## Blockers and Open Questions

No blockers. No real model was asked, so how well the local model fills the form
in English and Ukrainian is open. The plan lists the live checks.

## Process Audit

- The context was compacted during the round.
- The tests of the tool, the scheduler, and the wiring were seen failing before
  the code was written. So were the 3 scenarios.

## Follow-up

- Owner: run the live checks of chunk 7 in the plan.
- Next round: chunk 8, "Google sign-in and calendar". Start with the notes at
  the end of the plan's round log.
