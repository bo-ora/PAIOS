# Session: Implementation — Settings, Secrets, Autostart

Date: 2026-12-25
Role: implementation
Status: completed

## Objective

Build chunk 16 of `docs/plans/telegram-assistant-build.md`: every setting is documented,
secrets stay out of Git and logs, and the assistant starts again after a restart of the
machine. Done when its three scenarios of `operations.feature` pass without their `@wip` tag
and all checks pass.

## Outcome

- `src/paios/settings.ts` is the only file that names environment variables. A test finds
  every read in `src` by its type and compares it with `.env.example` and `HOW_TO_USE.md`.
- `./paios assistant autostart on` writes a launchd or systemd definition that starts the
  assistant at login and after a crash; `autostart off` removes it. Neither talks to
  launchd or systemd.
- `autostart on` refuses when a setting exists only in the terminal, and names it.
- The assistant puts a large log aside by itself when a login service started it.

## Artifacts

- `src/paios/settings.ts`, `src/paios/assistant-process/autostart.ts`, and `log-file.ts`
  (new); the files that named variables now take the names from `settings.ts`
- `tests/paios/settings.test.ts`, `autostart.test.ts`, and the helpers
  `environment-reads.ts`, `settings-documents.ts`, `login.ts` (new); changes in the
  command tests and `tests/assistant/world/process-world.ts`
- `.env.example`, `HOW_TO_USE.md`, `docs/operations/`, ADR-0009 §12, the build plan

## Decisions

In the plan under "Decisions", marked 16.

## Verification

- 941 of 941 tests pass, the files of `npm test` run in two parts: 914 of 914, and all
  27 process tests in their last run. Lint, type checks, story lint, build, Python tests, repository validation, and
  `git diff --check` pass.
- The full run had one failure in the process tests, with the Mac asleep in the middle of
  the test. It passed alone, twice, and in the last run of the process tests.
- 20 deliberate breaks in copies are all noticed; unbroken copies pass.

## Blockers and Open Questions

- No definition was loaded by launchd or systemd. The live checks are owed to the owner,
  listed in the plan.

## Process Audit

- The first run of the scenarios found two faults in the new test helpers: the versions of
  Node.js have the type of an environment, and Git tracks a link to a folder.
- The first run of the breaks was void for the scenarios, because the copies lacked the
  story files. The repeated run judged them.
- A break showed that the reader of systemd units was too lenient. It is strict now.
- The Mac slept twice for 30 minutes during test runs.
- A test process of an earlier session (started 2026-12-24 21:24) is still there, idle. It
  was left alone.

## Follow-up

- Next chunk: 17 in the plan, the final audit and clean install.
- The owner runs the live checks of chunk 16.
