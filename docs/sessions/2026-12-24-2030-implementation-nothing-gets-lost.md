# Session: Implementation — Nothing Gets Lost

Date: 2026-12-24
Role: implementation
Status: completed

## Objective

Build chunk 5 of the Phase 9 plan, "Nothing gets lost". Done when its scenario
passes without its marker, and tests stop the assistant between each pair of
steps in ADR-0009 §3 without losing or doubling a message.

## Outcome

A message is stored, or written to a spool when the store is away, before
Telegram is told that it arrived. Answers follow from a table, one lane per
chat, and survive a restart. Lost connections are waited out, long replies come
in parts, and voice messages are transcribed in a worker thread. The bot stops
on Ctrl+C after the work in hand and logs JSON lines without message text.

After a crash, one part of a reply may be sent twice. Telegram offers no way to
exclude that.

## Artifacts

- `src/paios/telegram/`: `intake.ts`, `spool.ts`, `request-queue.ts`,
  `request-lanes.ts`, `retry.ts`, `split-reply.ts` (new); `assistant.ts`,
  `capture.ts`, `messaging.ts`, `sources.ts`, `telegram-provider.ts`
- `src/paios/knowledge/`: `transcription.ts`, `transcription-worker.ts`,
  `storage-failure.ts` (new); `audio-processing.ts`, `backup.ts`, `database.ts`
- `src/paios/`: `logging.ts`, `stop-signal.ts`, `durable-files.ts` (new);
  `cli.ts`
- `tests/paios/`: `nothing-lost.test.ts`, `crashing-assistant.ts`,
  `delivery.test.ts`, `transcription.test.ts` (new); `tests/assistant/`
- `HOW_TO_USE.md`, `docs/operations/development-environment.md`,
  `docs/TECH_DEBT.md` (TD-009 updated), ADR-0009 §3 (amended)

## Decisions

Recorded under "Decisions" in `docs/plans/telegram-assistant-build.md`, marked
with chunk 5. ADR-0009 §3 was amended: a message and its request are two
repeatable writes, not one transaction.

## Verification

- `npm test`: 470 of 470.
- `npm run lint`, `npm run typecheck`, `npm run lint:features`, Python tests,
  repository validation, and `git diff --check` pass.
- Of 14 deliberate breaks in copies of the compiled code, 13 turned tests red.
  The last showed that no test crashed while the spool was emptied. A test was
  added, and the break now turns it red.

## Blockers and Open Questions

No blockers. Nothing was run against real Telegram, Ollama, or whisper. The
plan lists the live checks for the owner.

## Process Audit

- The context was compacted several times during the round.
- Two older tests failed only in the first full run, late in the round, because
  single suites were run before. One checked the cut that this chunk replaces
  with splitting; the other used an option that no longer exists.

## Follow-up

- Owner: run the live checks in the plan.
- Next round: chunk 6, "Model providers". Start with the notes at the end of
  the plan's round log.
