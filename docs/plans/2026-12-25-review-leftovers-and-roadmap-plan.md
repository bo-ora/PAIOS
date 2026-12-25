# Staged Build Plan: Close the nine findings left open by the review cap

Status: Completed
Date: 2026-12-25

## Context

The no-mistakes gate of branch `telegram-assistant` was capped at three fix
rounds. Its last re-review raised nine findings that were left unfixed and
the branch was pushed with them. One bears on the owner's no-credits rule:
the build loop can exit on a credits reading while the build session it
started keeps running. This plan closes all nine, credit stop first.

The owner also asked, while this plan was being written, for an interactive
HTML roadmap that always shows the real state of the whole project: the big
chunks of work as a clickable dependency graph (what can run in parallel,
what must follow what), a detail view per chunk, the end goal and where we
are. It is added here as Task 4, with a check that keeps it from drifting.

## Task Summary

Nine small fixes: three in the build loop script, three in the assistant's
code, three in tests that prove too little. Plus one new document: an
interactive roadmap page. No new dependency, no change to any approved
scenario wording.

## Acceptance Criteria

| ID | Criterion | Source |
|----|-----------|--------|
| AC-1 | When a usage reading taken during a round, or the session itself, shows a request served from paid usage credits, `scripts/build-loop.sh` ends the running build session before it exits; any other exit of the loop while a session runs also ends that session before the lock is released. | finding `credit-stop-leaves-session-running` (derived) |
| AC-2 | A `BUILD_LOOP_USAGE_CEILING` that is not a number above 0 and at most 1 is refused by preflight, for `--check` and for a real run. | finding `usage-ceiling-fails-open` (derived) |
| AC-3 | In assist mode, a summary request that does not follow the talk (no earlier turns, or a personal request) and names a topic with matching records is answered from those records; a Ukrainian personal request such as "підсумуй мої плани" is recognised as personal. A request that follows the talk still summarizes the conversation, as HOW_TO_USE.md says. | finding `assist-topic-summary-without-records` (derived) |
| AC-4 | A number whose first digit group is `0`, such as "0,750 кг" or "0.500 kg", is read as a decimal, not as 750 or 500. | finding `chart-reads-decimals-as-thousands` (derived) |
| AC-5 | The binding of "the transcript is stored in the memory of ..." fails unless the stored text equals the spoken words. No scenario wording changes. | finding `voice-story-passes-without-transcript` (derived) |
| AC-6 | The seal test checks by resolved imports that no module outside the knowledge modules and the terminal imports `searchRecords`, `listRecords` or `getRecord`, and its title says that. The behaviour test beside it stays. | ADR 0009; finding `unscoped-read-source-regex` |
| AC-7 | The bar-height test asserts that exactly the bars of the two largest values cross the chosen row. | finding `bar-height-not-proven` (derived) |
| AC-8 | `./paios assistant start` prints the same cloud-model notice the serve process prints. | HOW_TO_USE.md "the bot states it at start"; finding `start-hides-model-notice` |
| AC-9 | `scripts/build-loop.sh --check` makes the same read-only checks as a real run (sign-in, lock, clean tree) before printing "Ready to run."; a STOP file ends the loop with its own exit status, documented in `docs/operations/build-loop.md`. | finding `loop-check-overstates-readiness` (derived) |
| AC-10 | The gate passes and no approved `Scenario:` title or `Then` line changes. | AGENTS.md |
| AC-11 | `docs/roadmap.html` opens from disk with no network and shows: the end goal, the current position, overall progress, and every phase of `docs/ROADMAP.md` as a tile in a dependency graph where tiles in one column can run in parallel and arrows show what must come first. | owner's request (derived) |
| AC-12 | Clicking a tile shows that phase's detail in place: its value, what is built, what is left, its done criteria and links to its requirement and plan. | owner's request (derived) |
| AC-13 | `python3 scripts/validate_repository.py .` fails when the phases, their statuses or their dependencies in `docs/roadmap.html` differ from `docs/ROADMAP.md`, and `AGENTS.md` tells every session to update both when the state changes. | owner's request "always up to date" (derived) |

## Context Gathered

- Roadmap gate: Phase 9 is executing; this work is inside it.
- Unresearched facts this plan rests on: none.
- Reuse: `tests/test_build_loop.py` already runs the loop in a temporary
  world with stand-in `claude`, `sleep`, `date`, `npm` and `git` commands;
  all loop cases extend it. The cloud-model notice is built once and reused
  by `start`, not copied. The size and "left out" wording stay as they are.
- Files outside the repository or in the knowledge store touched: none.

## Tasks

### Task 1: Build loop — credit stop, ceiling check, readiness check
- Agent: `subagent`
- Description: In `scripts/build-loop.sh`: keep the running session's pid at
  script level and make the EXIT trap end that session and wait for it
  before removing the lock, so `stop_for_credits` and every other exit
  mid-round leave nothing running. Refuse a ceiling outside (0, 1] in
  `preflight`. Make `--check` run the sign-in, lock and clean-tree checks
  without changing anything. Give the STOP-file stop its own exit status
  and document every exit status in `docs/operations/build-loop.md`.
- Done when: new cases in `tests/test_build_loop.py` fail before the change
  and pass after it: a credits reading during a round leaves no session
  process alive and exits 3; a terminated loop leaves no session alive;
  ceilings `80%`, `0,80`, `80`, `0` are refused; `--check` reports not ready
  when signed out, locked or dirty; a STOP file gives the documented status.
- Test handling: Python unit tests only; no scenario.
- Context: `scripts/build-loop.sh` (`stop_for_credits`, `probe_usage`,
  `run_round`, `preflight`, the EXIT trap, the `--check` branch),
  `tests/test_build_loop.py`, `docs/operations/build-loop.md`.
- Constraints: never weaken the usage ceiling or the credit checks; no paid
  usage credits: no task starts unattended model runs without a usage
  ceiling; tests use the stand-in `claude` only, never the real one; nothing
  is pushed.
- Needs user approval: no
- AC IDs satisfied: AC-1, AC-2, AC-9
- Dependencies: none

### Task 2: Assistant code — topic summary, chart decimals, start notice
- Agent: `subagent`
- Description: (a) In assist mode, send a topic summary whose words match
  records down the grounded answer path, and make the shared personal
  pattern cover Ukrainian possessives. (b) Do not read a number whose first
  group is `0` as thousands-grouped. (c) Print the cloud-model notice from
  `./paios assistant start`, built by the same function serve uses.
- Done when: a regression test for each fails before and passes after;
  `HOW_TO_USE.md` needs no change because the code now does what it says.
- Test handling: unit tests under `tests/paios/` beside the existing ones
  for requests, charts and assistant commands; no scenario.
- Context: `src/paios/telegram/memory-tools.ts` (`summarizeTopic`),
  `src/paios/telegram/ask.ts` (`handleConversation`, `personalFactPattern`),
  `src/paios/reports/chart-numbers.ts`,
  `src/paios/assistant-process/commands.ts` and `serve.ts`.
- Constraints: no live call to Telegram, a calendar, email, a web service
  or a cloud model; personal content never leaves the machine except as the
  owner chose; an approved `Scenario:` title or `Then` line is never
  changed; no new dependency; nothing is pushed.
- Needs user approval: no
- AC IDs satisfied: AC-3, AC-4, AC-8
- Dependencies: none

### Task 4: Interactive roadmap page
- Agent: `subagent`
- Description: Create `docs/roadmap.html`: one self-contained file (inline
  CSS and script, no network, no dependency) with the project's state in
  one embedded JSON block. Header: end goal, current phase, overall
  progress bar. Body: phases as compact tiles laid out in columns by
  dependency depth, arrows for "must come first", colour and a text label
  for status (completed, in progress, approved, provisional). Click or
  keyboard-select a tile to open its detail panel beside the graph; Phase 9
  shows its 11 features with scenario counts and the work still open. No
  dates are invented: where the roadmap has none, the page says what is
  left, not when. Extend `scripts/validate_repository.py` to compare the
  page's phases, statuses and dependencies with `docs/ROADMAP.md`, add one
  rule to `AGENTS.md` ("when project state changes, update
  `docs/ROADMAP.md` and `docs/roadmap.html` together"), and link the page
  from `README.md`.
- Done when: the page renders in the built-in browser in light and dark
  mode with every phase visible on one screen and a working detail panel;
  a Python test shows validation failing for a wrong status, a missing
  phase and a wrong dependency, and passing for the real files.
- Test handling: Python unit test beside the existing validator tests; the
  page itself is checked by opening it, not by a scenario.
- Context: `docs/ROADMAP.md` (phase table and Mermaid graph),
  `scripts/validate_repository.py` and its tests under `tests/`,
  `docs/plans/telegram-assistant-build.md` for Phase 9's detail.
- Constraints: no machine-specific paths or personal data in the page;
  no new dependency; nothing is pushed. `AGENTS.md` is an instruction file:
  the change is one added rule, recorded here as approved by the owner.
- Needs user approval: no
- AC IDs satisfied: AC-11, AC-12, AC-13
- Dependencies: none

### Task 3: Tests that prove too little
- Agent: `subagent`
- Description: (a) Make the voice-message observation require the stored
  text to equal the spoken words. (b) Replace the regex over source text in
  the seal test with a check of resolved imports of the three unscoped read
  functions, named for what ADR 0009 asks. (c) Make the bar-height test
  assert exactly which bars cross the row.
- Done when: each strengthened test is shown to fail against a deliberately
  broken copy of the behaviour (transcription that stores wrong words, a
  module importing an unscoped read, inverted bar heights) and passes
  against the real code; all 77 scenarios still pass.
- Test handling: changes tests and the test world only; feature files are
  not touched.
- Context: `tests/assistant/world/assistant-world.ts` (`storing`,
  `storingLocally`), `tests/assistant/silent-observer.test.ts`,
  `tests/assistant/operations.test.ts`, `tests/paios/chat-memory.test.ts`,
  `tests/paios/charts.test.ts`, ADR 0009.
- Constraints: an approved `Scenario:` title or `Then` line is never
  changed to make a test pass; no test is weakened; nothing is pushed.
- Needs user approval: no
- AC IDs satisfied: AC-5, AC-6, AC-7
- Dependencies: none

## Test Plan

From the test planner; rows grouped by criterion. "Loop" is
`tests/test_build_loop.py`; other files are under `tests/paios/`.

| # | AC | Scenario | Expected | Layer | Story verdict |
|---|----|----------|----------|-------|---------------|
| 1 | AC-1 | A usage reading reports credits while a session is alive | Exit 3, STOP written, session dead, lock removed | Unit (loop) | NO STORY, developer tooling |
| 2 | AC-1 | The session's own output reports credits | Same | Unit (loop) | NO STORY |
| 3 | AC-1 | SIGTERM, SIGHUP, SIGINT mid-round; an error exit mid-round | Session dead before the lock goes | Unit (loop) | NO STORY |
| 4 | AC-1 | A session that ignores SIGTERM | Killed after a short grace; loop does not hang | Unit (loop) | NO STORY |
| 5 | AC-2 | Ceiling `80%`, `0,80`, `80`, `0`, `-0.5`, `1.01`, `abc`, blank, `Infinity` | Refused, for `--check` and a run; no probe, no session | Unit (loop) | NO STORY |
| 6 | AC-2 | Ceiling unset, `1`, `0.5`, `.8` | Accepted | Unit (loop) | NO STORY |
| 7 | AC-3 | Assist mode, no earlier turns, topic with matching records | Answered from records with sources; no open conversation | Unit (`requests.test.ts`) | NO STORY, regression |
| 8 | AC-3 | Assist mode after a turn, "підсумуй мої плани" | Never open conversation | Unit (`requests.test.ts`) | NO STORY |
| 9 | AC-3 | Records of another chat match the topic | None supplied or cited | Unit (`requests.test.ts`) | NO STORY, seal told by `chat-memory.feature` |
| 10 | AC-3 | Ukrainian possessives match; look-alike words do not; English unchanged | As listed | Unit (`telegram.test.ts`) | NO STORY |
| 11 | AC-4 | `0,750 кг`, `0.500 kg`, `-0,750`, `0.000`; `1,200.50`, `12,000`, `1,250` unchanged | Decimals read as decimals | Unit (`charts.test.ts`) | NO STORY |
| 12 | AC-5 | `storing` given an audio row with empty text, wrong words, exact words | Only exact words tell the transcript line | Unit (`tests/assistant/`) | EXISTING: `silent-observer.feature` · "Stores a voice message as text" |
| 13 | AC-6 | Import check on the real sources and on fixtures (named, aliased, namespace, re-export, dynamic import; a local function of the same name) | Every import form reported; harmless cases not | Unit (`chat-memory.test.ts`) | NO STORY, architecture rule |
| 14 | AC-7 | Bars 10..60, one row | Exactly the bars for 50 and 60 cross it | Unit (`charts.test.ts`) | EXISTING: `reports.feature` · "Sends a chart as an image" |
| 15 | AC-8 | `assistant start` with a cloud model, local model, per-chat choice either way, no owner, already running | Start prints what serve prints, in every branch | Unit (`assistant-commands.test.ts`) | NO STORY, regression |
| 16 | AC-9 | `--check` signed out, locked, dirty, STOP present; clean | "Ready to run." only when a real run would start; nothing changed | Unit (loop) | NO STORY |
| 17 | AC-9 | STOP at start and mid-round | Exit status 4, documented with 0 to 3 | Unit (loop) | NO STORY |
| 18 | AC-13 | Roadmap page with a wrong status, a missing phase, a wrong dependency; the real files | Validation fails three times, passes once | Unit (Python) | NO STORY, repository tooling |
| 19 | AC-11, AC-12 | Open the page; select each tile | All phases on one screen; detail panel opens | Opened in the built-in browser | NO STORY, document |

### Stories

none. No scenario is added or changed.

## In-Session Verification

1. The gate: `npm run lint`, `npm run typecheck`, `npm run lint:features`,
   `npm test`, `python3 -m unittest discover -s tests`,
   `python3 scripts/validate_repository.py .`, `git diff --check`. Settles
   AC-10 and, through the new tests, AC-1 to AC-9 and AC-13.
2. `git diff --exit-code 1be10f0 -- 'tests/assistant/*.feature'`. Settles
   AC-10.
3. Open `docs/roadmap.html` in the built-in browser, light and dark, and
   select each tile. Settles AC-11, AC-12.
4. Each strengthened test (AC-5, AC-6, AC-7) is shown failing against a
   temporary mutation that is then reverted; the implementer reports the
   failing output.

The loop script is not run against the real checkout: after AC-9 its
`--check` asks the real sign-in.

## Live Smoke Scripts

None. Nothing here needs a real account or model.

## Risks and Open Questions

- "1,250 кг" stays ambiguous and is still read as 1250; the finding names
  it only as related. Recorded in `docs/TECH_DEBT.md`, not changed.
- `src/paios/profiles/entries.ts` reads record text straight from the
  database; the import check of AC-6 does not cover that, only the
  behaviour test does. Recorded in `docs/TECH_DEBT.md`.
- Decided here, as the smallest reading of each finding: `--check` says
  "Not ready" and exits 2 when a real run would not start, a STOP file
  included; `start` prints the model notice also when the assistant is
  already running; the tests prove the session process ends, not every
  subprocess a real session may have started.
- The roadmap page shows no dates, because the roadmap holds none.
- The fixes land as new commits on `telegram-assistant`, which is already
  on GitHub. They stay local until the owner asks for a push.

## Execution

Run by `/execute-staged-build`. After the last task it runs its own review
and validation; neither is a task here. Review fix rounds are capped at
three, by the owner's rule. No scenario wording is approved or changed by
this plan. The executor stores the approved plan at
`docs/plans/2026-12-25-review-leftovers-and-roadmap-plan.md`.

## Outcome

Deviations: the bar-height test (AC-7) was done with Task 2, which owns the
same file. Added beyond the tasks, test first: `build-loop-usage.mjs` reads
a refused window as full and a warned one as nearly full.

### Review

Two rounds: rules, design, and a code review in the first. Round 1 raised
15 findings after merging; 13 fixed, 2 recorded as tech debt (TD-023,
TD-024). Round 2 raised nothing critical or high: rules none, design one
medium (TD-024) and two low, both fixed.

Fixed after review: the roadmap page and validation took dependencies from
the diagram, not the table; the page listed finished work as open;
validation did not check the current phase, titles, required fields or
scenario counts; `start` could show a model notice that a later `/model`
had made untrue; a usage warning was read as a full window; two functions
were overlong.

### Evidence

- Gate at `9e6c48b`, run by an independent validator on 2026-12-25:
  `npm run lint`, `npm run typecheck`, `npm run lint:features` (77
  scenarios, 0 `@wip`), `npm test` (1045 pass, 0 fail),
  `python3 -m unittest discover -s tests` (60 pass),
  `python3 scripts/validate_repository.py .`, `git diff --check`.
- `git diff --exit-code 1be10f0 -- 'tests/assistant/*.feature'`: no change.
- Roadmap page opened in a browser at 1280x800, light and dark; all ten
  tiles open their detail; no network request. Keyboard selection was not
  exercised.
- Mutation evidence, by the implementers, reverted afterwards: a fake
  transcription storing other words fails "Stores a voice message as text";
  an aliased `getRecord` import under `src/paios/telegram/` fails the
  import check; inverted bar heights fail the bar test.
- Nothing pushed: `origin/telegram-assistant` is still at `1be10f0`.
