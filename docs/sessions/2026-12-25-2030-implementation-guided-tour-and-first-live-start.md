# Session: Implementation — Guided Tour and First Live Start

Date: 2026-12-25
Role: implementation
Status: completed

## Objective

Get the assistant running on the owner's machine for live testing, and build
what the owner asked for while it was being set up: a tour in which the bot
writes first and leads him through its abilities, one small step at a time.

## Outcome

The assistant runs on this machine with the local model. The guided tour is
built: `./paios assistant demo` or `/demo` starts it, the bot posts one step,
waits until the owner has tried it, and goes on by itself; `/demo next` skips
and `/demo stop` ends it. The tour has not been seen in a real chat yet: the
bot does not know the owner's group, because Telegram did not deliver the
event of the bot being added while it was off. One message of the owner to the
bot in that group registers it.

## Artifacts

- `docs/plans/2026-12-25-guided-tour-plan.md`
- `src/paios/tour/steps.ts`, `tours.ts`, `tour-scheduler.ts`
- `src/paios/telegram/assistant.ts`, `intent.ts`, `request-lanes.ts`,
  `request-queue.ts`, `chat-registry.ts`, `messaging.ts`,
  `telegram-provider.ts`
- `src/paios/assistant-process/commands.ts`, `src/paios/cli.ts`,
  `src/paios/knowledge/database.ts` (table `demo_tours`)
- `tests/assistant/guided-tour.feature` and `.test.ts`,
  `tests/assistant/world/assistant-world.ts`,
  `tests/paios/tour.test.ts`, `tests/paios/tour-wiring.test.ts`
- `HOW_TO_USE.md` ("Guided tour"), `docs/ROADMAP.md`, `docs/roadmap.html`,
  `docs/requirements/telegram-assistant-goal.md` (counts),
  `docs/plans/telegram-assistant-build.md` (live checks),
  `docs/TECH_DEBT.md` (TD-025, TD-026)

## Decisions

- The owner left during the session and handed the decisions over ("you are
  the head"). Plan mode was not used; the plan records each choice taken for
  him. He has not read the wording of the seven new scenarios.
- The tour is work inside Phase 9 that the approved goal does not name. It was
  added at the owner's request.
- Ollama was installed from the official, notarized app with the owner's yes,
  because Homebrew has no built package for this Intel Mac and builds it and
  its tool chain from source.
- A line of `.local/secrets.env` that named a missing voice program was
  removed, and the owner id the owner gave was added. No value of the file was
  read; a copy of the earlier file lies beside it.
- No knowledge store existed on this machine, so the backup before the first
  start was not needed.

## Verification

- Gate by an independent validator on the staged change: lint, type check,
  feature lint (12 feature files, 84 scenarios, none tagged), 1127 Node
  tests, 60 Python tests, repository validation, `git diff --check`. The full
  Node suite was run once more after the last fix.
- Review: three rounds. Round 1 raised 12 findings after merging; 10 were
  fixed with a regression test each, 2 recorded as TD-025 and TD-026. Round 2
  found one regression that the fix pass had introduced (a group known only
  from the allow list was no longer heard after an upgrade to a supergroup);
  it was fixed. Round 3 found nothing.
- Live: `./paios assistant start` ended with `ready` twice, the second time
  on the build with the tour; `status` showed every part well; `./paios
  telegram doctor` showed "Owner: configured". `./paios assistant demo`
  refused with "There is no group to hold the tour in", as built.

## Blockers and Open Questions

- The three live scripts of the tour and 58 earlier live checks are owed.
- No pull request is open and CI has not run for this branch.
- The commit of this session is local. Pushing it needs the owner's word.
- The old stashes and reflog entries of the first story library still exist;
  the owner has not answered whether to erase them.

## Process Audit

- The first answer to the owner's wish for a self-led demo was a table of
  lines for him to type. He had asked for the opposite and said so. The wish
  should have been taken as the requirement at once.
- A reviewer's finding was passed to the fixer with a remedy that was wrong
  ("insert nothing when there was no row"). The next review round caught the
  regression it caused. Findings are handed on as findings; the remedy is the
  fixer's to check against existing behaviour.
- The first Homebrew install ran for ten minutes behind a pipe that hid its
  output. Long installs are run with their log kept.

## Follow-up

- The owner writes once to the bot in his group; the tour then starts.
- Record the tour's live results in `docs/plans/telegram-assistant-build.md`
  and on `docs/roadmap.html`.
- Pull request and CI for `telegram-assistant`.
