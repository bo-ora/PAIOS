# Session: Implementation — History import

Date: 2026-12-24
Role: implementation
Status: completed

## Objective

Build chunk 11 of `docs/plans/telegram-assistant-build.md`: the owner attaches a
Telegram Desktop export, and it becomes memory of that chat. Done when the six
scenarios of `history-import.feature` pass without their `@wip` tag and all checks pass.

## Outcome

- An addressed `.json` file is imported after the permission check, in transactions of
  200 messages. The bot reports how many were imported, skipped, and left out.
- Messages the chat holds already are skipped, whether imported before or heard live.
- A file that is no export, an account export, a file above 20 MB, a forwarded file,
  and a failed download each get an explanation.

## Artifacts

- `src/paios/telegram/history-import.ts` (new), `src/paios/telegram/assistant.ts`,
  `src/paios/telegram/messaging.ts`, `src/paios/telegram/telegram-provider.ts`
- `src/paios/knowledge/chat-memory.ts`, `src/paios/knowledge/message-sources.ts`
- `tests/paios/history-import.test.ts` (new), `tests/assistant/history-import.test.ts`,
  the story world, and the chat memory contract
- `HOW_TO_USE.md`, `docs/TECH_DEBT.md` (TD-011), the build plan

## Decisions

Recorded in the plan under "Decisions", marked 11. They follow ADR-0009 §11.

## Verification

- 777 of 777 Node tests, run as four parallel processes. Lint, type checks, story lint,
  Python tests, repository validation, and `git diff --check` pass.
- 20,000 messages in 7.9 s with the test file alone, 21.6 s under the full parallel
  run; about 100 live messages were captured during each.
- 15 deliberate breaks were all caught, and an unbroken copy passed.

## Blockers and Open Questions

- No real export was read. Three live checks are owed to the owner, listed in the plan.

## Process Audit

- The first run of the deliberate breaks had to be stopped: one of them made the test
  with 20,000 messages quadratic. The second run left that test out where it was not
  needed and took 30 s.
- The story tests first looked for the export under a wrong block label. Four scenarios
  failed for that reason until the label was corrected.

## Follow-up

- Next chunk: 12, Profiles.
- The owner runs the live checks of chunk 11.
