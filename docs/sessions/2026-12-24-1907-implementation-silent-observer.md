# Session: Implementation — Silent Observer

Date: 2026-12-24
Role: implementation
Status: completed

## Objective

Build chunk 2 of the Phase 9 plan, "Silent observer". Done when its 11
scenarios pass without their `@wip` tag and the chunk's extra conditions hold.

## Outcome

In a group the bot stores what is said and replies only to a mention, a reply
to its own message, or a command that names it. It listens only to the owner's
private chat, the listed chats, and the groups the owner adds it to; it leaves
any other group. An edit changes the stored text, and an upgrade to a
supergroup takes the memory along.

## Artifacts

- `src/paios/telegram/`: `chat-registry.ts` (new), `telegram-provider.ts`,
  `messaging.ts`, `assistant.ts`, `intent.ts`, `ask.ts`, `capture.ts`,
  `config.ts`, `doctor.ts`
- `src/paios/knowledge/`: `chat-memory.ts`, `message-sources.ts`, `database.ts`
- `src/paios/cli.ts`
- `tests/paios/silent-observer.test.ts`, `fake-telegram.ts`,
  `messaging-contract.ts` (new), and `tests/assistant/`
- `HOW_TO_USE.md`, `.env.example`, `docs/operations/`, `docs/TECH_DEBT.md`
  (TD-009 and TD-010 added)

## Decisions

Recorded under "Decisions" in `docs/plans/telegram-assistant-build.md`, marked
with chunk 2. ADR-0009 §2 to §4 govern them.

## Verification

- `npm test`: 339 of 339.
- `npm run lint`, `npm run typecheck`, `npm run lint:features`, Python tests,
  repository validation, and `git diff --check` pass.
- Ten deliberate breaks in a copy of the compiled code each turned tests red.

## Blockers and Open Questions

No blockers. The order of Telegram's notices around a supergroup upgrade is
not confirmed; the plan lists a live check for it. The live checks were not
run: the build may not call real services.

## Process Audit

- The context was compacted several times during the round.
- The first failure of the new tests was a missing module, so their assertions
  were not seen failing. The deliberate breaks were added for this.

## Follow-up

- Owner: turn group privacy off in @BotFather before adding the bot to a group,
  and run the live checks in the plan.
- Next round: chunk 3, "Answers with sources". Start with the notes at the end
  of the plan's round log.
