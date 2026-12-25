# Session: Planning — Telegram Assistant Build

Date: 2026-12-24
Role: planning
Status: completed

## Objective

First round of the unattended Phase 9 build: record the architecture and
write the ordered build plan. Done when both are committed and every story
scenario belongs to exactly one chunk.

## Outcome

The architecture and a plan of 17 build chunks covering all 77 scenarios are
written. No code changed. Reading the code showed that chats are not sealed
today: only recall filters by chat, and capture deduplicates across chats.
The first chunk fixes this.

## Artifacts

- `docs/architecture/decisions/0009-phase-9-family-assistant-architecture.md`
- `docs/plans/telegram-assistant-build.md`

## Decisions

Recorded in ADR-0009 and in the plan's "Decisions" section. ADR-0009 changes
parts of ADRs 0005, 0006, 0007, and 0008 and names each change.

## Verification

- Before the change, `npm test` passed 267 of 267; 77 of those are scenario
  placeholders marked as not built.
- A script counted the scenarios in the stories and in the plan: 77 in both.
- The full check list of `scripts/build-loop-prompt.md` was run before the
  commit and passed.
- Command-line flags named in ADR-0009 were read from the `--help` output of
  the installed `claude` and `codex` tools. No model was called.

## Blockers and Open Questions

- Nothing blocks chunk 1.
- Whether Codex can be kept from reading local files with its shell tool off
  is checked in chunk 6.
- The PNG rasterizer for charts is chosen in chunk 14.

## Process Audit

- Two subagents mapped the storage layer and the tests; the messaging code and
  stories were read directly.
- The plan's file name has no date because the build loop expects this name.
- This file's name uses local time, not UTC, so that it sorts after the
  previous session, which did the same.

## Follow-up

- Build chunk 1, "Sealed store and test world".
