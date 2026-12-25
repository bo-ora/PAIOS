# Session: Implementation — Review Leftovers and Roadmap Page

Date: 2026-12-25
Role: implementation
Status: completed

## Objective

Close the nine findings a capped review left open on the Phase 9 branch,
the build loop's credit stop first, and give the owner an interactive page
that shows the real state of the whole project. Done when the gate passes
and no scenario wording changed.

## Outcome

All nine findings are closed. A credits stop, a signal or an error during a
build round now ends the build session before the loop exits. The page
`docs/roadmap.html` shows every phase in a dependency graph taken from the
phase table, marks what can start now, and opens a detail view per phase.
Repository validation holds the page to `docs/ROADMAP.md`.

## Artifacts

- `docs/plans/2026-12-25-review-leftovers-and-roadmap-plan.md`
- `scripts/build-loop.sh`, `scripts/build-loop-usage.mjs`,
  `docs/operations/build-loop.md`, `tests/test_build_loop.py`
- `src/paios/telegram/ask.ts`, `memory-tools.ts`,
  `src/paios/reports/chart-numbers.ts`,
  `src/paios/assistant-process/instance.ts`, `serve.ts`, `commands.ts`
- `tests/assistant/world/assistant-world.ts`,
  `tests/assistant/observations.test.ts`,
  `tests/paios/unscoped-read-imports.ts` and four test files beside it
- `docs/roadmap.html`, `scripts/validate_repository.py`,
  `tests/test_roadmap_page.py`, `AGENTS.md` (one rule), `README.md`
- `docs/ROADMAP.md` (diagram corrected to the table),
  `docs/TECH_DEBT.md` (TD-021 to TD-024)

## Decisions

- Dependencies on the roadmap page come from the phase table, which the
  roadmap declares authoritative; "informed by" links are shown apart.
- A phase without a hard dependency waits for the phases that inform it.
- `--check` of the build loop exits 2 when a real run would not start; a
  STOP file ends the loop with status 4.

## Verification

- Gate passed at `9e6c48b`, run by an independent validator: 1045 Node
  tests, 60 Python tests, lint, type check, feature lint, repository
  validation, `git diff --check`.
- No feature file changed since `1be10f0`.
- Two review rounds; see the plan's Outcome section.

## Blockers and Open Questions

- The two fix commits are local. Pushing them needs the owner's word.
- No pull request is open and CI has not run for this branch.
- The owner's live checks against real Telegram, Google and a real model
  are not done.

## Process Audit

- A reviewer found the roadmap page contradicting the roadmap's own rule
  that the table outranks the diagram. The task brief named the diagram as
  the source; reading the roadmap's first paragraph would have avoided it.
- The validator's first report was an empty placeholder sent before its
  test run ended. It was not taken as a result; the full report was asked
  for.

## Follow-up

- TD-023: end a build session's whole process group.
- TD-024: read the table's dependency column clause by clause.
- Update `docs/roadmap.html` whenever the state changes.
