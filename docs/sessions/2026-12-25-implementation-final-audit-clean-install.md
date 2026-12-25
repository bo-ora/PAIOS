# Session: Implementation — Final Audit and Clean Install

Date: 2026-12-25
Role: implementation
Status: completed

## Objective

Build chunk 17 of `docs/plans/telegram-assistant-build.md`, the last one: a guide that
leads from a clean machine to a running assistant, an audit against the Definition of
Done, and a security review with its fixes. Done when no scenario is marked as not built
and all checks pass.

## Outcome

- `HOW_TO_USE.md` starts with "Set up a new machine", "Move to another machine", and
  "Update PAIOS". Tests run these commands as they are written, except the update.
- The audit found no stub, unscoped read, or tool without a `Grant`. Four gaps in
  reliability are fixed.
- The security review found nothing of high severity. Its five findings are fixed.
- All 77 scenarios pass. What is left of Phase 9 are the owner's live checks.

## Artifacts

- `HOW_TO_USE.md`, `README.md`, `scripts/bootstrap.sh`, `lde.sh`,
  `docs/operations/development-environment.md`
- `src/paios/telegram/`, `src/paios/knowledge/`, `src/paios/google/auth.ts`,
  `src/paios/actions/web-links.ts`
- `tests/paios/clean-install.test.ts` and its helpers `clean-machine.ts` and
  `setup-guide.ts`; `tests/assistant/world/install-world.ts`
- `docs/TECH_DEBT.md`, `docs/ROADMAP.md`, ADR-0009, the build plan

## Decisions

In the plan under "Decisions", marked 17.

## Verification

- `npm test`: 958 of 958. Lint, type checks, story lint, build, Python tests, repository
  validation, and `git diff --check` pass.
- 10 deliberate breaks in a copy are all noticed; the unbroken copy passes.

## Blockers and Open Questions

- No real download or service was used, and no Linux machine was at hand. The live checks
  are owed to the owner, listed in the plan.

## Process Audit

- The regression tests of the fixes were seen failing before the code changed, except the
  one for the link pattern: its first text passed on the old code. The text was replaced,
  and the old pattern measured by a script instead.
- An older test failed after the fixes because it took a lost connection for a final
  failure. It now uses a refusal; new tests cover the lost connection.

## Follow-up

- The owner runs the live checks in the plan.
- After that: the phase review of Phase 9 and the state `completed` in the roadmap.
