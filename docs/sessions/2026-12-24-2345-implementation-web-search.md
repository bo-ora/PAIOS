# Session: Implementation — Web Search

Date: 2026-12-24
Role: implementation
Status: completed

## Objective

Build chunk 9 of the Phase 9 plan, "Web search". Done when its 2 scenarios pass
without their markers, a test proves that a chat on the local model sends only the
person's words, and web pages can trigger no tool.

## Outcome

With `PAIOS_WEB_SEARCH=claude-subscription`, a permitted person asks for a web search
in their own words. Claude Code searches with its search tool alone and gets only
that message. The chat's own model answers from the findings and the chat's memory.
The reply lists both kinds of sources apart, and each link is one the search gave.

Web search stays off without the setting.

## Artifacts

- `src/paios/actions/`: `web-search.ts`, `web-search-provider.ts`, `web-links.ts` (new)
- `src/paios/web/claude-web-search.ts`, `src/paios/synthesis/claude-code.ts` (new)
- `src/paios/synthesis/`: `claude-provider.ts`, `cli-prompt.ts`, `operations.ts`,
  `provider.ts`, `select.ts`
- `src/paios/telegram/`: `ask.ts`, `assistant.ts`, `config.ts`, `doctor.ts`,
  `sources.ts`; `src/paios/cli.ts`
- `tests/paios/` and `tests/assistant/`
- `HOW_TO_USE.md`, `.env.example`, `docs/operations/credentials.md`,
  `docs/TECH_DEBT.md` (TD-011), ADR-0009 §8. No new dependency.

## Decisions

Recorded under "Decisions" in `docs/plans/telegram-assistant-build.md`, marked with
chunk 9. ADR-0009 §8 now says why Codex is not an adapter for web search.

## Verification

- 708 of 708 tests, run as two processes with the files of `npm test`.
- Lint, type checks, story lint, Python tests, repository validation, and
  `git diff --check` pass.
- 6 of 6 integration tests with the installed Claude Code and Codex against a server
  on this machine.
- 18 deliberate breaks in copies of the compiled code all turn tests red.

## Blockers and Open Questions

No blockers for the code. No real search was made; the plan lists the live checks.
Whether Telegram leaves the broken-up names in the text untapped is not confirmed.

## Process Audit

- The context was compacted once during the round.
- Most of the unit tests were written after the code; the two stories came first.
- One deliberate break had no effect and looked like a gap in the tests. It was
  corrected and repeated.

## Follow-up

- Owner: turn extra usage off, then run the live checks of chunk 9 in the plan.
- Next round: chunk 10, "Email and morning brief".
