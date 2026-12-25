# Session: Implementation — Profiles

Date: 2026-12-24
Role: implementation
Status: completed

## Objective

Build chunk 12 of `docs/plans/telegram-assistant-build.md`: a short profile of
preferences for each trusted person, used only where everyone is trusted. Done when the
eight scenarios of `profiles.feature` pass without their `@wip` tag and all checks pass.

## Outcome

- A background loop reads what trusted people wrote, on the local model, and keeps each
  preference with its source message. It remembers what it read across restarts.
- Answers use the profiles only when the members Telegram counts are exactly the bot and
  confirmed trusted people. Any doubt means no profile.
- A person can see their own profile and have an entry forgotten for good.

## Artifacts

- `src/paios/profiles/` (new), and changes in `src/paios/telegram/`,
  `src/paios/synthesis/`, `src/paios/people/people.ts`, `src/paios/knowledge/database.ts`
- `tests/paios/profiles.test.ts`, `tests/paios/profiles-in-chats.test.ts`,
  `tests/assistant/world/profile-story.ts` (new), `tests/assistant/profiles.test.ts`,
  the story world, and the messaging contract
- `HOW_TO_USE.md`, the build plan

## Decisions

Recorded in the plan under "Decisions", marked 12. They follow ADR-0009 §6 and §9.

## Verification

- 817 of 817 tests, run as four processes side by side and `knowledge.test.ts`
  alone after them, with the files that `npm test` runs; lint, type checks, story lint,
  build, Python tests, repository validation, and `git diff --check` pass.
- 5 deliberate breaks were all caught.

## Blockers and Open Questions

- No real model and no real Telegram group was used. Four live checks are owed to the
  owner, listed in the plan.

## Process Audit

- The third background loop called the model in older tests, whose messages looked long
  past. Their clocks now stand close to the messages.
- Two full runs failed. One failure was a flaky test from chunk 11, now fixed. The other,
  `audio diagnostics validate configured executables and model without exposing paths`,
  failed twice beside the other test processes and passes alone. The 5 s limit for
  starting a program is the likely cause: a new script took up to 4.4 s to start under
  the same load. It was not changed here; the final run has that file on its own.
- A `nothing-lost.test.js` process from before this session was still running, idle. It
  was left alone.

## Follow-up

- Next chunk: 13, HTML reports.
- The owner runs the live checks of chunk 12.
