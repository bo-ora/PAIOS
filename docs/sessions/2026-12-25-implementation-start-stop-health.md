# Session: Implementation — Start, Stop, Health

Date: 2026-12-25
Role: implementation
Status: completed

## Objective

Build chunk 15 of `docs/plans/telegram-assistant-build.md`: one command starts the
assistant, one stops it, one tells how it is. Done when its five scenarios of
`operations.feature` pass without their `@wip` tag and all checks pass.

## Outcome

- `./paios assistant start` checks the environment, starts the assistant in the
  background, and returns when the store, the scheduler, and the bot are well. When
  something is wrong it lists all of it and starts nothing.
- `./paios assistant stop` lets the work in hand finish; a second stop ends it at once.
- `./paios assistant status` tells the state of each part and of the local model.
- Only one assistant runs on a data directory. A lock held by the process ensures it.
- The `assistant` and `telegram` commands read `.local/secrets.env` themselves.

## Artifacts

- `src/paios/assistant-process/` and `src/paios/cli-context.ts` (new); changes in
  `src/paios/cli.ts`, `src/paios/telegram/`, and `src/paios/knowledge/database.ts`
- `tests/paios/assistant-process.test.ts`, `assistant-commands.test.ts`, the loopback
  helpers beside them, and `tests/assistant/world/process-world.ts` (new); changes in the
  story, doctor, CLI, and sign-in tests
- `HOW_TO_USE.md`, `docs/operations/`, the build plan

## Decisions

In the plan under "Decisions", marked 15.

## Verification

- 928 of 928 tests, with the files of `npm test` run three at a time; lint, type checks,
  story lint, build, Python tests, repository validation, and `git diff --check` pass.
- Plain `npm test` was not green in this round: at best 925 of 928 on the final code, with
  the Mac at 23% of its speed. Three audio tests of Phase 1 ran into a 10 s launch limit.
- 13 deliberate breaks in copies of the compiled code are noticed, one of them by running
  into the time limit; unbroken copies pass.

## Blockers and Open Questions

- The commands were not run with the owner's settings, the real Telegram, or Ollama. The
  live checks are owed to the owner, listed in the plan.

## Process Audit

- The first full run failed one test: the sign-in command now names the new commands for
  a restart, and its test still expected `telegram serve`. It now expects both commands.
- The first run of the deliberate breaks was void for the command tests: the unbroken
  copy failed too, because the Mac slept and ran at 23% of its speed. The repeated run
  told time limits from failed tests, and showed a break that no test noticed. Two tests
  cover it now.
- Two full runs after that, on the slow machine, failed 6 and 2 tests. Three were audio tests
  of Phase 1 that ran into their 10 s limit for a program launch. The others were command
  tests; two of them running side by side held up each other's servers. They now run one
  after another.

## Follow-up

- Next chunk: 16 in the plan.
- The owner runs the live checks of chunk 15.
