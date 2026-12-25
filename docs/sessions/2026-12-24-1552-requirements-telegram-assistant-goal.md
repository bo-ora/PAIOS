# Session: Requirements — Telegram Assistant Goal

Date: 2026-12-24
Role: requirements
Status: completed

## Objective

After six months away, recall where PAIOS stands and shape one goal with a
definition of done for a large, mostly unattended build session to be started
in a new session.

## Outcome

The owner described, for the first time in the repository, what he means by a
"Telegram CRM": topic-based Telegram chats with a silent bot that remembers
the chat and helps when pinged. The goal and its definition of done are
written as a proposed requirements document. The route changed from building
the assistant inside PAIOS to assembling it from existing tools.

No detailed CRM requirements existed before this session. The repository, its
git history, session summaries, raw session logs, and all 18 Codex transcripts
(2026-06-21 to 2026-06-23) contained only the one-line roadmap entry.

## Artifacts

- `docs/requirements/telegram-assistant-goal.md` (new, Status: Proposed)
- `docs/sessions/2026-12-24-1552-requirements-telegram-assistant-goal.md`
- `docs/research/2026-12-24-hermes-mem0-verification.md` (new)
- `.env.example` (new)
- `tests/support/` (new): feature binder, step log, and feature lint on the
  official Gherkin parser, with their own tests
- `tests/assistant/*.feature` (new): 11 features, 76 scenarios, all tagged
  `@wip`, not yet approved by the owner
- `tests/assistant/*.test.ts` (new): placeholder bindings that fail for all
  76 scenarios, included in `npm test`
- `scripts/build-loop.sh`, `scripts/build-loop-prompt.md` (new): the
  unattended build loop and its per-round instructions
- `docs/operations/build-loop.md` (new): how to start, watch, and stop it
- `package.json`, `tsconfig.test.json`, `eslint.config.mjs`: `lint:features`
  script; assistant tests added to lint, type checks, and the test run

Nothing is committed. `docs/ROADMAP.md` is unchanged.

## Decisions

Authoritative record: `docs/requirements/telegram-assistant-goal.md`.
Decisions were spoken on a voice call and transcribed by speech recognition;
the owner has not yet reviewed the written form.

Product:

- "CRM" means memory and assistance for topic-based Telegram chats, not a
  contact database.
- Telegram is kept over a single-user AI app because several people can share
  one conversation with the assistant.
- The bot is silent until pinged, and stores what is said in its chats.
- Version 1 covers two trusted chats: owner and bot; owner, wife, and bot.
- Each chat's memory is sealed from other chats, enforced outside the model
  prompt.
- The owner is super admin. Everyone else gets a limited default preset that
  the owner can edit per person.
- Profiles are built only for the owner and his wife, and used only in chats
  where every member is trusted.
- Old history comes from a Telegram Desktop export attached to the chat.
  Oversized exports are deferred.
- Version 1 actions: web search, calendar events, reminders.
- A scheduled text morning brief goes to the private chat and covers
  calendar, email, and plans only.
- Rich reports on request are in version 1, in whatever form fits, limited to
  one or two screens of important information.
- The system must be documented well enough to move to another machine or a
  cloud host: usage and launch guide, every environment variable explained,
  and one CLI command that checks the environment and starts everything.
- The result must be production grade, built start to finish with no
  shortcuts or workarounds; unavoidable compromises go in the debt register.
- Deferred: broker and exchange connectors, audio brief or podcast, news in
  the brief, chats with untrusted people, buying or booking.

Technical direction:

- Do not build an orchestrator or the answering logic. Use Hermes as the
  harness.
- Use an existing memory provider. Default is Mem0 self-hosted; switch if it
  cannot isolate chats or run on local models. Honcho self-hosted was the
  alternative discussed.
- Do not build a custom PAIOS memory provider now. Judge the result first,
  then iterate.
- The main model must be switchable between a Codex subscription, a Claude
  Code subscription, and a local model. Subscriptions are preferred over a
  pay-per-use API where terms allow.
- Bulk and memory processing run on local models.

Cost:

- The build uses the current higher-tier subscription.
- Day-to-day running should fit an entry-level subscription of about 20 USD
  or EUR per month.
- Fully local reasoning was judged not cheaper today because of hardware
  cost, so a hybrid of local models and a subscription is the target.

Working method:

- The build should run with as little owner attention as possible, in
  session-sized chunks that each start from a fresh context.
- The owner judges the finished result against the definition of done
  instead of answering questions during the build.

Testing:

- Specify behavior as executable Given/When/Then scenarios in Gherkin
  feature files, combined with contract tests at every replaceable boundary.
- Stories are written first, marked not built, and serve as requirements and
  as the definition of done each build session checks itself against.

- Build in a staged flow (plan, stories first, subagent tasks, one review
  round, independent validation), adapted to PAIOS and to unattended
  running.
- Claude Code performs the build; Hermes is a component of the result.
- The build runs past 22:00 if usage limits allow.
- The build runs as a script-driven loop of fresh Claude Code sessions, one
  chunk each, not as one long session. The loop, not a session, decides
  completion, with guards for rounds, time, stalls, and usage limits.

## Verification

File and command names in this record follow the Gherkin feature files that
replaced the first story format on 2026-12-25
(`docs/plans/2026-12-25-gherkin-feature-files-plan.md`).

- `npm run lint`, `npm run typecheck`, `npm test` (178 passing, 76 of them
  scenarios expected to fail until built), and `npm run lint:features` passed.
- The build loop was dry-run in a disposable copy with a stand-in for Claude
  Code: a usage-limit stop was detected and retried without counting the
  round, a normal round that mentions limits was not misread, leftovers were
  stashed, the stall guard stopped the loop, and a round that removed every
  marker without real tests was rejected by the checks (76 failures).
- Headless Claude Code behavior was checked against its documentation; the
  exit code on a usage limit is undocumented.
- `./paios status` and `docs/ROADMAP.md` read for current position.
- Searches for "CRM" and related terms across the repository, `git log --all`,
  `docs/sessions/`, `.local/paios-sessions/`, and `~/.codex` transcripts.
- `python3 scripts/validate_repository.py .` passed.
- `git diff --check` clean.

## Blockers and Open Questions

- The owner has not reviewed the stories line by line.
- The unattended loop has been dry-run against a stand-in only; its
  usage-limit detection is untested against a real limit.
- Live checks wait on the owner: bot in the chats, Telegram user ids, local
  runtimes on the host machine, and subscription and Google sign-ins.
- This laptop's organization-managed settings may limit unattended runs.

## Correction and Final Direction (later the same day)

The first half of this session worked from a stale checkout. This laptop was
47 commits behind `origin/master`: Phases 1 to 3 were already complete there,
including a working Telegram assistant, with approved requirements and ADRs.
Statements above that PAIOS stood at Phase 1 and that the Telegram assistant
did not exist were wrong, and the Hermes and Mem0 direction was chosen
without that knowledge.

After the merge the owner decided, in writing:

- Extend the existing PAIOS Telegram assistant. Hermes and Mem0 are rejected.
- Rewrite the goal and the build loop for that route. Done:
  `docs/requirements/telegram-assistant-goal.md` is now Phase 9, approved;
  `scripts/build-loop-prompt.md` and `docs/operations/build-loop.md` follow.
- Stories adjusted where they assumed Hermes; one scenario added for the
  cloud-model opt-in. 77 scenarios in total.
- Telegram ids, adding the bot to chats, runtimes, and sign-ins are deferred
  to the owner's live testing. The build tests against fakes.
- Start the unattended build as soon as possible.
- Push nothing to GitHub until the owner asks. A local `pre-push` hook
  enforces it.

The roadmap gained Phase 9, executing ahead of Phases 4 to 8 at the owner's
direction. The secrets file is `.local/secrets.env`, restored on this laptop
by the owner.

## Process Audit

- The session did not check `git status` against the remote before
  describing the project's state. One `git fetch` at the start would have
  avoided hours of work in the wrong direction.

- The owner expected detailed CRM requirements to exist. They did not; time
  was spent confirming the absence across every local source.
- Requirements were gathered by voice. This avoided long written
  question-and-answer rounds but leaves transcription errors possible.

## Follow-up

- Start the build: `caffeinate -i scripts/build-loop.sh`.
- After it stops, read `docs/plans/telegram-assistant-build.md` and
  `.local/build-loop/BLOCKED.md`, do the owner steps in the goal document,
  and run the live checks the plan lists as owed.
