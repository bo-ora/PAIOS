# Session: Implementation — Model Providers

Date: 2026-12-24
Role: implementation
Status: completed

## Objective

Build chunk 6 of the Phase 9 plan, "Model providers". Done when its 8 scenarios
pass without their `@wip` tag and all three providers pass one contract.

## Outcome

`PAIOS_MAIN_MODEL` selects the local model, the Claude Code subscription, or the
Codex subscription for the owner's private chat. Every other chat stays on the
local model until the owner sends `/model` there. There is no way from a local
model that is down to a cloud one.

Both subscriptions run through the vendor's command-line tool without tools,
settings, or files of this machine. A reached limit is told with its reset time,
or with the words that it is unknown. The Claude adapter stops before a usage
window is full and after any paid credit. This protection has gaps; they are in
TD-012 and TD-013.

## Artifacts

- `src/paios/synthesis/`: `claude-provider.ts`, `codex-provider.ts`,
  `codex-tools.ts`, `cli-prompt.ts`, `model-error.ts`, `operations.ts`,
  `select.ts`, `subprocess.ts` (new); `ollama-provider.ts`
- `src/paios/telegram/`: `assistant.ts`, `chat-registry.ts`, `config.ts`,
  `doctor.ts`, `intent.ts`, `requests.ts`, and others; `src/paios/cli.ts`
- `tests/paios/`: `main-model.test.ts`, `model-provider.test.ts` and its
  contract, `subprocess.test.ts`, `model-tools.integration.ts`,
  `model-fakes.ts` (new); `tests/assistant/`
- `package.json`: the script `test:model-integration`; no new dependency
- `HOW_TO_USE.md`, `.env.example`, `docs/operations/credentials.md`,
  `docs/TECH_DEBT.md` (TD-012 to TD-014 new), ADR-0009 §6 (amended)

## Decisions

Recorded under "Decisions" in `docs/plans/telegram-assistant-build.md`, marked
with chunk 6. ADR-0009 §6 governs them.

## Verification

- `npm test`: 554 of 554.
- `npm run test:model-integration`: 5 of 5, with the installed Claude Code
  2.1.358 and Codex 0.146.0 against a server on this machine.
- `npm run lint`, `npm run typecheck`, `npm run lint:features`, Python tests,
  repository validation, and `git diff --check` pass.
- 18 deliberate breaks in copies of the compiled code each turned tests red.

## Blockers and Open Questions

No blockers. No real model service was called and no real sign-in was used, so
the quality and speed of real answers are open. The plan lists the live checks.

## Process Audit

- The context was compacted during the round.
- The tests of the settings, `/model`, and the 8 scenarios first ran after the
  code existed and passed at once. They were not seen failing; the deliberate
  breaks are the evidence that they can.

## Follow-up

- Owner: turn extra usage off in the Claude account before choosing a
  subscription, then run the live checks in the plan.
- Next round: chunk 7, "Scheduler and reminders". Start with the notes at the
  end of the plan's round log.
