# Session: Implementation — Google Sign-In and Calendar

Date: 2026-12-24
Role: implementation
Status: completed

## Objective

Build chunk 8 of the Phase 9 plan, "Google sign-in and calendar". Done when its 4
scenarios pass without their `@wip` tag and failure paths are tested.

## Outcome

The owner connects a Google calendar with `./paios assistant google-login`. A
permitted person adds events in their own words; a missing or unclear part leads
to a question. A repeated request creates one event. If Google fails, the bot says
that no event was created, or that it could not confirm it.

The owner widens or narrows a person's permissions by message. Code reads that
message, and any word it does not know stops the change.

A mistake in the reminders was fixed: a vague day with a time meant today.

## Artifacts

- `src/paios/google/`: `auth.ts`, `calendar.ts` (new)
- `src/paios/actions/`: `calendar.ts`, `calendar-provider.ts`, `permissions.ts`,
  `span.ts` (new); `when.ts`, `reminders.ts`
- `src/paios/`: `connector-error.ts`, `settings-file.ts` (new); `cli.ts`
- `src/paios/telegram/`: `assistant.ts`, `config.ts`, `doctor.ts`,
  `messaging.ts`, `retry.ts`, `telegram-provider.ts`
- `tests/paios/` and `tests/assistant/`
- `HOW_TO_USE.md`, `.env.example`, `docs/operations/credentials.md`,
  `docs/TECH_DEBT.md` (TD-011). No new dependency.

## Decisions

Recorded under "Decisions" in `docs/plans/telegram-assistant-build.md`, marked
with chunk 8. ADR-0009 §3, §4, §5, §7, and §8 govern them.

## Verification

- `npm test`: 666 of 666.
- `npm run lint`, `npm run typecheck`, `npm run lint:features`, Python tests,
  repository validation, and `git diff --check` pass.
- 18 deliberate breaks in copies of the compiled code. Two were not noticed at
  first; tests were added, and all 18 now turn tests red.

## Blockers and Open Questions

No blockers for the code. Google and a real model were never called; the plan
lists the live checks. The calendar works only after the owner has made a Google
project and signed in.

## Process Audit

- The context was compacted several times during the round.
- The first run of the deliberate breaks proved nothing, because the unbroken copy
  failed too. It was repeated with a copy that passes.
- A lint fix made two tests fail; they were corrected without changing what they
  assert.

## Follow-up

- Owner: connect the calendar and run the live checks of chunk 8 in the plan.
- Next round: chunk 9, "Web search".
