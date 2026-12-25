# Staged Build Plan: Gherkin feature files

Status: Approved
Date: 2026-12-25

## Task Summary

Replace the Markdown story format and its story tool with standard Gherkin
feature files, read by the official `@cucumber/gherkin` parser and bound to
the existing Node tests by a small binder that belongs to PAIOS. The 77
approved scenarios keep their titles and `Then` lines word for word.

The owner chose this over a move to the full Cucumber runner, which would
have meant redesigning the test harness for every scenario.

## Acceptance Criteria

| ID | Criterion | Source |
|----|-----------|--------|
| AC-1 | Every scenario title and every `Then` line is identical before and after | request (derived) |
| AC-2 | Each scenario stays bound to one test that drives the real code | request (derived) |
| AC-3 | A `@wip` scenario passes only while its test fails | request (derived) |
| AC-4 | A scenario without a test, and a bound title without a scenario, fail the run | request (derived) |
| AC-5 | The old story tool and its files are gone from the tree | request |
| AC-6 | The build loop counts scenarios and unbuilt scenarios from feature files | request (derived) |
| AC-7 | The gate passes | AGENTS.md |

## Context Gathered

- State gate: Phase 9 is executing; this change is inside it.
- New dependencies: see Risks and Open Questions.
- Reuse: the assistant test worlds and all 77 scenario tests are kept; only
  the binding and the log of observed outcomes change names.

## Tasks

### Task 1: Binder, step log and feature lint
- Agent: `inline`
- Done when: `tests/support/` holds the binder, the step log, the lint and
  their tests; AC-3 and AC-4 are covered by those tests.
- AC IDs satisfied: AC-3, AC-4

### Task 2: Convert the stories and rebind the tests
- Agent: `inline`
- Done when: 11 feature files replace 11 story files, every test binds
  through the new binder, and a comparison of the old and new files shows
  the same titles and `Then` lines.
- AC IDs satisfied: AC-1, AC-2, AC-5

### Task 3: Scripts and documents
- Agent: `inline`
- Done when: `package.json`, the build loop, its prompt, the goal, the plan
  and the session records name feature files, `@wip` and `lint:features`.
- AC IDs satisfied: AC-6

## Test Plan

| # | AC | Scenario | Layer | Story verdict |
|---|----|----------|-------|---------------|
| 1 | AC-1, AC-2 | The 77 assistant scenarios | Story | EXISTING, format changed only |
| 2 | AC-3, AC-4 | Binder rules, `@wip`, unbound scenarios, lint | Unit | NO STORY, test tooling |

### Stories

None new. One `Given` line was added where a story carried a file as a text
block: `the file result.json holds`, in `history-import.feature`.

## In-Session Verification

1. The gate: `npm run lint`, `npm run typecheck`, `npm run lint:features`,
   `npm test`, `python3 -m unittest discover -s tests`,
   `python3 scripts/validate_repository.py .`, `git diff --check`. Settles
   AC-7.
2. A comparison of scenario titles and `Then` lines taken from the old story
   files with those the binder reads from the feature files. Settles AC-1.
3. `scripts/build-loop.sh --check` reports 77 scenarios, 0 not built.
   Settles AC-6.

## Live Smoke Scripts

None. The change touches no runtime behaviour.

## Risks and Open Questions

- New npm dependencies, development only, pinned: `@cucumber/gherkin` 43.1.2
  and its message types `@cucumber/messages` 35.0.0, both MIT, both from the
  Cucumber project. Reason: the official parser makes the feature files
  standard Gherkin, so no home-made grammar has to be maintained. The owner
  approved the parser with this plan; the second package is the one it
  already depends on, declared so the binder's import is explicit.

- Each `Then:` heading of the old format had a one-line summary. It is kept
  as a comment above the `Then` lines and is not compared by any test, as
  before.

## Review

One round: rules, design, and a code review of `tests/support/`. Rules
confirmed all 77 titles and 208 `Then` lines unchanged and no test weakened.
Fixed after review: tags on the Feature line, misspelled keywords swallowed
as description, `Scenario Outline` without examples, empty steps, a test
that never reads the outcomes, `@wip` hiding errors other than a failed
assertion, a lint that accepted a test which binds nothing or a folder the
test run skips, the lint's exit code when run through a link or on no
files, and the build loop counting scenarios with its own text search. A second
round raised one more, also fixed: a `@wip` test that passes without reading
the outcomes counted as not built.

## Evidence

- Gate passed on 2026-12-25, run by an independent validator: 976 tests, 0
  failures.
- Comparison passed: 77 scenarios, 208 `Then` lines identical.
- `scripts/build-loop.sh --check`: 77 scenarios, 0 not built, 0 untested.
