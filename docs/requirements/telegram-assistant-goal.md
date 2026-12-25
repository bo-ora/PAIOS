# Phase 9: Telegram Family Assistant

Status: Approved
Date: 2026-12-24

The owner approved this goal on 2026-12-24 by choosing the direction and
instructing that the unattended build start. Requirements were gathered on a
voice call and confirmed in writing where noted in the session record. The
owner has not reviewed the stories line by line; a story that turns out wrong
is handled by the rule under "Verification Method".

## Purpose

Telegram becomes the single place where the owner, and later his wife, work
with a personal AI assistant. Each Telegram chat is one topic (family budget,
food, a trip). A bot sits in the chat, stays silent, remembers what is said,
and helps when someone pings it: answering from the chat's history, searching
the web, managing calendar and reminders, and producing compact reports.

The value Telegram adds over a single-user AI app is collaboration: several
people share one conversation with the same assistant.

## Direction

Extend the existing PAIOS Telegram assistant. Do not replace it.

Phases 1 to 3 already deliver, in `src/paios/knowledge/` and
`src/paios/telegram/`: capture of text, voice, and documents; local
transcription; durable local storage with full-text search; source-cited
answers from a local model behind a replaceable synthesis interface;
workspaces per chat and topic; an allow-list; recovery without message loss;
recall, record view, summaries, and multi-turn dialogue. This phase builds on
those modules and their interfaces and keeps their guarantees.

Hermes Agent with Mem0 was evaluated and rejected on 2026-12-24. It ships
actions, scheduling, and file delivery, but fails chat sealing, per-person
permissions, and sourced answers, and enforcing them would rest on
undocumented plugin behavior. See
`docs/research/2026-12-24-hermes-mem0-verification.md`.

What this phase adds to the existing assistant:

- group-chat behavior: silent capture, reply only when pinged;
- retrieval sealed to the chat it is asked in;
- people, roles, and permissions enforced in code;
- profiles for trusted people;
- import of Telegram Desktop exports;
- actions: web search, calendar events, reminders;
- a scheduler, a morning brief, and durable reminders;
- compact rich reports;
- selectable model providers beyond the local one;
- one-command start and complete operating documentation.

## Version 1 Scope

Two trusted chats:

1. **Private chat:** the owner and the bot.
2. **Family chat:** the owner, his wife, and the bot.

Chats with other people are out of scope for version 1 as a supported use,
but the permission, sealing, and profile rules must already hold for them,
and the stories test those rules with a guest.

## Definition of Done

The build is done when all of the following are demonstrated by the stories
in `tests/assistant/`.

1. **Silent observer.** The bot stores what is said in its chats and stays
   silent until it is pinged: by mention, by a reply to its message, or by
   any message in the private chat. It leaves a chat the owner did not add
   it to.
2. **Per-chat memory.** A question asked in one chat cannot retrieve another
   chat's memories. The seal is enforced in code before any model is
   involved, and a memory request without a chat identity is refused.
3. **Answers with sources.** An answer about the past cites the messages it
   came from, says so when the chat holds nothing, and lists web sources
   apart from chat sources.
4. **History import.** A Telegram Desktop export attached to a chat is
   imported into that chat's memory on the owner's request, without
   duplicates. Exports above the bot file-size limit are out of scope.
5. **People and permissions.** The bot identifies the speaker by Telegram
   user id. The owner is super admin. Everyone else gets a limited default
   preset the owner can edit. A refusal is decided in code, before any tool
   runs.
6. **Profiles.** The bot builds compact, sourced preference profiles for the
   owner and his wife only, and uses them only in chats where every member
   is trusted.
7. **Actions.** When pinged, the bot can search the web, create calendar
   events, and set, list, cancel, and deliver reminders, including a
   reminder that came due while the system was off.
8. **Morning brief.** A scheduled text brief arrives each morning in the
   private chat and nowhere else, covering calendar, email, and plans.
   Summaries on request work in any chat and use that chat only.
9. **Rich reports.** On request the bot produces a report from the chat's
   information in the form that fits: interactive HTML, chart, timeline,
   tree, or slides. A report is one or two screens holding only what
   matters, self-contained, and lists its sources.
10. **Replaceable model.** The main model is one setting: local, Claude Code
    subscription, or Codex subscription. Storing a message never calls a
    model. Personal content leaves the machine only when the owner has
    chosen a cloud model for that chat.
11. **Documented and portable.** One command checks the environment and
    starts everything; one stops it; one reports health. Every setting is
    documented. The system can be moved to another machine or a cloud host
    by following the usage guide alone.

## Architecture Constraints

These follow from the existing code and its approved decisions (ADRs 0002,
0003, 0005 to 0008) and bind the build.

- **Reuse the interfaces.** Messaging, synthesis, storage, and transcription
  stay behind their existing interfaces. New external capabilities (calendar,
  email, web search, agent, scheduler clock) each get an interface, a fake
  for tests, and a contract test.
- **Chat identity is mandatory.** Every read of chat memory takes the
  workspace identity as a required argument. There is no code path that
  searches all chats on behalf of a chat.
- **Permissions sit at the boundary.** The messaging boundary resolves the
  speaker and their permissions before intent handling; a capability is
  checked before its tool is invoked.
- **Cloud models are opt-in.** The Phase 2 rule holds: the default never
  sends personal content off the machine. The subscription providers run the
  vendor's own command-line tool headless under the owner's login, selected
  per chat by the owner, with the disclosure documented in the usage guide.
- **Agent work is narrow.** Web search and report generation may delegate to
  a headless agent, with no tool access to the knowledge store, the secrets
  file, or the shell beyond what the task needs. The bot never exposes a
  terminal, file access, or cross-chat search to a chat.
- **Durable scheduling.** Reminders, the brief, and queued messages are
  stored locally and survive restarts.
- **No embeddings.** Retrieval stays lexical, as approved. Semantic memory is
  a later phase.

## Quality Bar

The result must be production grade, built from start to finish with no
shortcuts and no workarounds standing in for real behavior.

- Every Definition of Done item works end to end. No stubs, mocks, or
  hard-coded answers remain in the running system.
- The system survives a restart without losing stored messages, permissions,
  profiles, or schedules.
- Failures (network loss, model errors, provider limits, Telegram errors)
  are handled, retried where safe, and logged. Nothing is dropped silently.
- Secrets live only in `.local/secrets.env`, never in Git or logs.
- Isolation and permission tests prove one chat cannot read another and a
  restricted person is refused.
- Lint, type checks, tests, and repository validation pass.
- Any compromise that could not be avoided is recorded in
  `docs/TECH_DEBT.md` with its reason. An unrecorded shortcut is a defect.

## Verification Method

- **Stories.** Each item is specified as executable Gherkin feature files
  in `tests/assistant/` (12 features, 84 scenarios; the guided tour, 7 scenarios, was added at the
  owner's request on 2026-12-25), bound to Node tests by
  the binder in `tests/support/`. A scenario whose code does not exist is
  bound to a failing test and tagged `@wip`.
- **Red to green.** A chunk is finished when its scenarios pass without the
  tag and nothing earlier has turned red. The build is finished when no
  scenario is tagged `@wip` and the full suite is green.
- **Stories are protected.** A session must not change a scenario's title or
  `Then` lists to make a test pass. A story that is wrong or cannot be met
  is left as it is, recorded in the plan under "Story changes needing
  approval", and decided by the owner.
- **Faked boundaries.** Stories run against fakes for Telegram, models,
  calendar, email, web, and the clock, as the existing suite does. They
  assert facts, not model wording.
- **Contract tests** cover every replaceable boundary; each real adapter
  must pass the same contract as its fake.
- **Live smoke tests.** As `AGENTS.md` requires, behavior that depends on a
  local runtime or model needs one recorded live local smoke test. Where
  this machine lacks the runtime or the owner's credentials, the smoke test
  is recorded as owed to the owner, not skipped silently.

## Build Method

The build runs as the unattended loop in `scripts/build-loop.sh`; see
`docs/operations/build-loop.md`. Each round is one fresh session that builds
one chunk. Within a chunk the flow is: plan from the stories, bind stories
first, build until they pass, review, verify, commit. The loop, not a
session, decides completion.

This is a deliberate, owner-approved exception to the repository's two human
gates (requirements approval and plan approval): the requirements are this
document, and the owner delegated plan approval to the build for this phase.

## Decision Rules for the Unattended Build

When a choice is not covered here, the build decides, records the choice and
its reason in the plan or an ADR, and continues.

Stop a chunk and mark it blocked only for:

- a credential, sign-in, or account only the owner can provide;
- spending money;
- sending personal data off the machine;
- changing an approved story;
- installing system software.

## Owner Steps, Deferred to Testing

None of these block the build, which tests against fakes. The owner does
them when he starts live testing:

- add the bot to the chats and turn off its group privacy in BotFather;
- provide the Telegram user ids of the owner and his wife;
- run `scripts/bootstrap.sh` to install the local runtimes (Ollama, Whisper)
  on the machine that will host the bot;
- sign in to the chosen subscription tool, and to Google for calendar and
  email;
- run the live smoke tests the build lists as owed.

## Cost and Operating Constraints

- The local model remains the default, at no cost.
- A cloud model, when chosen, should fit an entry-level Claude Code or Codex
  subscription, used through the vendor's own tool under the owner's login.
- Storing messages, import, search, and scheduling never call a paid model.

## Out of Scope for Version 1

- Broker or exchange connectors and financial advice.
- Audio brief or personal podcast; news topics in the brief.
- Buying, booking, or logging in to websites on anyone's behalf.
- Automatic backfill through a Telegram user-account client.
- Semantic or vector retrieval.
- Image and PDF understanding.

## Later Ideas Mentioned

- A morning brief as audio to listen to on a walk.
- News and topic updates in the brief.
- Bank statement uploads for family-budget analysis.
- Broker and exchange account connectors.
- Adding friends to topic chats with restricted presets.
