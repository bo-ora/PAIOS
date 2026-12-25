# Staged Build Plan: Guided tour

Status: Approved (the owner delegated the decision on 2026-12-25)
Date: 2026-12-25

The owner asked for this in the session of 2026-12-25 and then left, saying
"i am going afk now you are the head". Plan mode was therefore not used: the
planner took the open choices below and recorded each one. The owner reviews
the scenario wording on return; a wording he rejects is changed with a new
approval, as for any approved story.

## Task Summary

The bot can lead its owner through what it does. The owner starts a tour from
the terminal or with `/demo`; the bot then writes first in the owner's group,
shows one small ability per message, waits until the owner has tried it, and
goes on by itself until everything is shown.

Constraints: owner-started only; the tour's own texts are fixed and call no
model; the silent-observer rules hold outside a tour; no approved scenario
title or `Then` line changes.

## Acceptance Criteria

| ID | Criterion | Source |
|----|-----------|--------|
| AC-1 | The owner starts the tour from the terminal while the assistant runs; the bot then posts the first tour message in the owner's group without being pinged. | request (derived) |
| AC-2 | Each tour message presents exactly one small demo: the ability, exactly what to write or do, what to expect. | request (derived) |
| AC-3 | When the owner has done the step and the bot's own answer (if any) was sent, the bot posts the next step by itself; someone else's message, or an action of the wrong kind, does not advance it. | request (derived) |
| AC-4 | The tour covers silent storing, answers with sources, sealed per-chat memory, summary, reminder, voice, chart, report, and ends with a closing message that names the abilities needing setup. | request (derived) |
| AC-5 | The tour survives a restart and continues at the same step. | request (derived) |
| AC-6 | The owner can skip a step and end the tour (bot command and terminal); after the end the bot is a silent observer again. | request (derived) |
| AC-7 | Only the owner can start, skip, or end a tour; another person's `/demo` is refused in code. | request (derived) |
| AC-8 | The terminal command refuses with a reason when the assistant is not running, no owner is set, or no group exists. | request (derived) |
| AC-9 | No existing scenario title or `Then` line changes; outside a tour, behaviour is unchanged; the tour sends nothing to a model. | request (derived) |
| AC-10 | `HOW_TO_USE.md`, `/help` and the assistant usage text describe the tour. | request (derived) |

The owner's words: "once bot is up and running you will instruct it to
message me in that group and it start demo itself and led me through
possibilities i have with it", and "i expect bot to message me and instruct me
of what i can try and how (iteratively one small demo at a time until all
featurers covered)".

## Context Gathered

- Roadmap gate: Phase 9, Telegram Family Assistant, `in-progress`; inside it.
  The tour is not in `docs/requirements/telegram-assistant-goal.md`; it is an
  owner request added to the phase, recorded in the session summary.
- Unresearched facts this plan rests on: that Telegram delivers the event of
  the bot being added to a group after the bot was offline, and the form
  `/demo@botname next` — both settled by the live smoke scripts, not assumed
  by a test.
- Reuse:
  - `Scheduler` and `runScheduler` in `src/paios/scheduler/scheduler.ts`; the
    tour is one more entry in the `schedulers` list of `assemble()` in
    `src/paios/telegram/assistant.ts`.
  - `MessagingProvider.sendReply`, `splitReply`, and the retry helpers in
    `src/paios/telegram/retry.ts`.
  - `ChatRegistry` in `src/paios/telegram/chat-registry.ts`, extended with a
    list of active chats; its `deactivate` and `migrate` end or move a tour as
    they do for reminders.
  - `withPermission` and the capability `manage permissions` for the owner
    check; `parseIntent` and `runIntent` for the command.
  - `openKnowledgeDatabase` and `currentSchema` in
    `src/paios/knowledge/database.ts`: a new table `demo_tours`, created with
    `CREATE TABLE IF NOT EXISTS`, no change of the schema version.
  - Deliberately not reused: the `reminders` table (its text is prefixed and it
    shows in a chat's reminder list) and `assistant_requests` (nothing polls
    it from outside the process).
- Files outside the repository or in the knowledge store touched: the table
  `demo_tours` is added to the knowledge store on the next open. It changes no
  existing table and needs no migration.

## Decisions taken for the owner

1. A step that expects an answer is done only when the request ended as
   `handled`. After a failed answer the owner uses `/demo next`.
2. Any addressed request of the owner counts at such a step, except the
   `/demo` commands themselves.
3. A silent step is done by an unaddressed text message of the owner. The
   text of step 1 says to write a new message, not a reply.
4. The voice step is done when the owner's voice message arrives; its text
   does not promise a transcript.
5. One action per step. Listing reminders and writing the numbers for the
   chart are described as optional or preparatory; only the named action
   advances.
6. One tour at a time. Starting again in the same chat posts the current step
   again; starting in another chat moves the tour there and begins at step 1.
7. `/demo` in the private chat answers that it belongs in a group. `/demo stop`
   works for the owner in any chat; `/demo next` only in the tour's chat.
8. The terminal picks the group the owner activated last. A group that is only
   listed in `TELEGRAM_ALLOWED_CHAT_IDS` is not picked; the message says so.
9. A tour belongs to a chat, not to a topic: the owner's messages in any topic
   of that chat count, and steps go to the chat's main thread.
10. Marking a step as posted is conditional on the step that was sent, so a
    step that finished while its text was on the way is not skipped.
11. A crash between the end of a request and the tour's note of it leaves the
    step open; `/demo next` recovers. Accepted.
12. The tour texts are English, as every fixed reply of the bot is.

## Tasks

### Task 0: Write Stories
- Agent: `staged-build-story-writer`
- Description: Write every scenario the `### Stories` block names, each tagged
  `@wip`, with a failing binding in `tests/assistant/guided-tour.test.ts`
- Done when: one scenario per named row, `npm run lint:features` passes,
  `npm test` passes with the new scenarios reported as not built yet
- Dependencies: none

### Task 1: Tour state, steps and scheduler
- Agent: `subagent`
- Description: Add `src/paios/tour/` with the durable tour store (table
  `demo_tours`), the nine steps with their fixed texts and kinds (`silent`,
  `answered`, `private`, `voice`, `closing`), the pure rule that decides
  whether an observed event finishes the current step, and a `Scheduler` that
  posts a step that was not posted yet. Add `list()` to `ChatRegistry` and let
  `deactivate` and `migrate` end or move a tour.
- Done when: unit tests cover rows 10, 11, 13, 14, 16, 17, 18 and 21 of the
  test plan and pass; nothing is wired into the assistant yet.
- Test handling: unit tests under `tests/paios/`; no scenario yet.
- Context: `src/paios/scheduler/scheduler.ts`, `src/paios/scheduler/reminders.ts`,
  `src/paios/telegram/chat-registry.ts`, `src/paios/knowledge/database.ts`,
  `src/paios/telegram/messaging.ts`, `src/paios/telegram/split-reply.ts`,
  `src/paios/telegram/retry.ts`; decisions 1 to 12 above.
- Constraints: Nothing is pushed: no `git push`, no pull request, no change of
  remote, no history rewrite, unless the owner asks for that exact action in
  this conversation. `.local/secrets.env` and any other secret is never read,
  printed or copied; only the names of its keys may be checked. No task makes
  a live call to Telegram, a calendar, email, a web service or a cloud model.
  Tests use fakes at the boundary. No paid usage credits. No system software
  is installed. Personal content never leaves the machine; one chat's memory
  is never readable from another chat. An approved `Scenario:` title or `Then`
  line is never changed to make a test pass. The tour module imports no model
  or synthesis provider and stores no tour text as a memory record. No new npm
  dependency.
- Needs user approval: no
- AC IDs satisfied: AC-2, AC-4, AC-5
- Dependencies: none

### Task 2: Commands, hooks and the test world
- Agent: `subagent`
- Description: Wire the tour into the assistant: `/demo`, `/demo next`,
  `/demo stop` in `parseIntent` and `runIntent`, owner only; the observation
  of the owner's messages in `storeMessage`, once per message cursor; an
  optional callback in `createRequestLanes` after a request is finished and
  its whole reply sent; the tour scheduler in `assemble()`; `demo` and
  `demo stop` in `assistantCommands` and `assistantUsage`; `/help`. In the
  test world, add the terminal start through the real command function, the
  Given and observation helpers the stories need, and a narrow exception to
  the "spoke unasked" guard: only the tour's chat, only a message equal to the
  step that became current in that `When`. Remove each `@wip` tag as its
  scenario passes.
- Done when: the seven scenarios pass without a tag; unit tests cover rows 8,
  9, 12, 15, 19, 20 and 22; the 77 earlier scenarios still pass.
- Test handling: makes all scenarios of `tests/assistant/guided-tour.feature`
  true; unit tests under `tests/paios/`.
- Context: `src/paios/telegram/assistant.ts` (`storeMessage`, `workOn`,
  `runIntent`, `helpReply`, `assemble`), `src/paios/telegram/intent.ts`,
  `src/paios/telegram/request-lanes.ts`, `src/paios/cli.ts`,
  `src/paios/assistant-process/commands.ts` and `instance.ts`,
  `tests/assistant/world/assistant-world.ts`, `tests/support/README.md`, and
  the module of Task 1.
- Constraints: as Task 1. In addition: outside a tour no reply, stored record
  or model call changes; a forwarded `/demo` is only stored; the guard
  exception must not exempt any other unasked message.
- Needs user approval: no
- AC IDs satisfied: AC-1, AC-3, AC-6, AC-7, AC-8, AC-9
- Dependencies: Write Stories, Task 1

### Task 3: Documentation and counts
- Agent: `inline`
- Description: Describe the tour in `HOW_TO_USE.md` (terminal and chat
  commands, owner only, what step 1 needs). Correct the stated counts of
  features and scenarios wherever a document gives them as a current fact.
  Add the three live smoke scripts to "Live checks owed to the owner" in
  `docs/plans/telegram-assistant-build.md`. Update `docs/ROADMAP.md` and
  `docs/roadmap.html` together if either names the count.
- Done when: verification steps 4, 7 and 9 pass.
- Test handling: none.
- Context: `HOW_TO_USE.md` "Use the Telegram Assistant" and "Groups";
  `docs/requirements/telegram-assistant-goal.md` "Verification Method".
- Constraints: as Task 1. No setup step of "Set up a new machine" changes,
  because a test runs those steps.
- Needs user approval: no
- AC IDs satisfied: AC-10
- Dependencies: Task 2

## Test Plan

| # | AC | Scenario | Expected | Layer | Story verdict |
|---|----|----------|----------|-------|---------------|
| 1 | AC-1, AC-2, AC-9 | Terminal start while the assistant runs | Step 1 is posted in the most recently activated group on the next tick, with no ping and no model use | Story | NEW — "Starts from the terminal and speaks first" |
| 2 | AC-3, AC-4 | Owner does each step in order | After the bot's own answer, the next step is posted; all abilities are visited; the closing message ends the tour | Story | NEW — "Leads the owner through every ability, one at a time" |
| 3 | AC-3 | Another person, or the owner doing the wrong kind of thing | The tour stays at its step; the bot behaves as usual | Story | NEW — "Waits for the owner to do what the step asks" |
| 4 | AC-6, AC-9 | `/demo next`, then `/demo stop` | The step is skipped; after stop, a silent owner message gets nothing | Story | NEW — "Skips a step and ends when the owner says so" |
| 5 | AC-5 | Restart in the middle of the tour | No step is repeated; the same step is still awaited | Story | NEW — "Continues at the same step after a restart" |
| 6 | AC-7 | Another person sends `/demo`, `/demo next`, `/demo stop` | Each is refused in code; the tour is unchanged | Story | NEW — "Lets only the owner run the tour" |
| 7 | AC-8 | Terminal start when the owner activated no group | Reason given, non-zero exit, no tour row | Story | NEW — "Says why it cannot start from the terminal" |
| 8 | AC-8 | Assistant not running; no owner id set | Each says its reason, exits non-zero, writes no tour row | Unit | no story |
| 9 | AC-1, AC-6 | CLI entries `demo`, `demo stop`; unknown `demo x` | Exit codes 0, non-zero, 2; `demo stop` ends the tour; with no tour it says so | Unit | no story |
| 10 | AC-1 | Choice of the group | Latest activated group wins; the private chat, deactivated chats and other channels are never chosen; ties are deterministic | Unit | no story |
| 11 | AC-2 | All nine fixed texts | Each has the ability, the exact thing to write and the expectation; 1 to 8 name `/demo next` and `/demo stop`; each fits the reply length; every quoted example parses to the intended intent | Unit | no story |
| 12 | AC-3 | A `/demo` command finishing its own request | It never counts as doing a step | Unit | no story |
| 13 | AC-3 | A request sent before the current step was posted finishes afterwards | No advance | Unit | no story |
| 14 | AC-3 | Same update twice; edited message; forwarded message; retried reply | At most one advance per message; edited and forwarded never advance; no advance until the request finishes | Unit | no story |
| 15 | AC-3 | Order of sending | The whole answer goes out, then the step | Unit | no story |
| 16 | AC-5 | Restart between advance and post; crash after send, before mark; send fails; store locked; a step finishes while its text is being sent | Posted once after restart; at most one repeat; retried with a pause; the tick never rejects; no step is skipped | Unit | no story |
| 17 | AC-5 | Existing version 5 database | `demo_tours` is created on open; existing rows untouched; the health check stays current | Unit | no story |
| 18 | AC-6 | Bot removed; chat gets a new id | The tour ends; the tour moves with the chat; nothing is sent to the old id | Unit | no story |
| 19 | AC-6, AC-7 | `/demo next` or `stop` with no tour; `/demo` in the private chat; `/demo` in an inactive chat | A short reason; no tour is created | Unit | no story |
| 20 | AC-7, AC-9 | `parseIntent` | `/demo`, `/demo next`, `/demo stop` recognised; `/demonstrate`, "demo" and `/demo please` behave as today; a forwarded `/demo` is only stored | Unit | no story |
| 21 | AC-9 | Tour isolation | No model call from tour code and `/demo` commands; tour texts are not stored as memory records | Unit | no story |
| 22 | AC-10 | `/help` and the usage text | Both name the tour; `/help` still fits its limit | Unit | no story |
| 23 | AC-10 | `HOW_TO_USE.md` | Describes terminal and chat commands, owner only, and what step 1 needs | Verification step 9 | no story |
| 24 | AC-1, AC-3 | Real Telegram delivers unaddressed, voice, private and `/demo@bot` messages | As in the scripts | Live smoke | no story |

### Stories

`tests/assistant/guided-tour.feature` (7 scenarios; counts go from 11 and 77
to 12 and 84)

```gherkin
Feature: Guided tour
  The owner asks for a tour, and the bot shows what it can do in the family chat, one small step at a time.

  Scenario: Starts from the terminal and speaks first
    The owner should not have to know what to say to begin.

    Given the bot is a member of the family chat
    And the assistant is running
    When the owner starts the tour from the terminal
    # the first step arrives without a ping
    Then the bot sends the tour step on silent remembering to the family chat
    And the step says what to write and what to expect
    And the step says how to skip it and how to end the tour
    And no model is asked

  Scenario: Leads the owner through every ability, one at a time
    Each step waits until the owner has tried the one before it.

    Given the bot is a member of the family chat
    And the tour is at the step on silent remembering in the family chat
    When the owner writes "We agreed to keep the food budget at 600 a month"
    Then the message is stored in the memory of the family chat
    And the bot sends the tour step on answers with sources to the family chat
    When the owner mentions the bot and asks "what is our food budget?"
    Then the bot sends 1 reply to the family chat
    And the bot sends the tour step on sealed memory to the family chat
    When the owner writes "what is our food budget?" in the private chat
    Then the bot sends 1 reply to the private chat
    And the reply does not know the food budget of the family chat
    And the bot sends the tour step on the summary of the day to the family chat
    When the owner mentions the bot and asks "summarize today"
    Then the bot sends 1 reply to the family chat
    And the bot sends the tour step on reminders to the family chat
    When the owner mentions the bot and asks "remind us in 2 minutes to stretch"
    Then the bot sends 1 reply to the family chat
    And the bot sends the tour step on voice messages to the family chat
    When the owner sends a voice message saying "buy rice and lentils"
    Then the transcript is stored in the memory of the family chat
    And the bot sends the tour step on charts to the family chat
    When the owner mentions the bot and asks "chart our food spending"
    Then the bot sends 1 image to the family chat
    And the bot sends the tour step on reports to the family chat
    When the owner mentions the bot and asks "make a report on our food budget as a timeline"
    Then the bot sends 1 file to the family chat
    And the bot sends the closing message of the tour to the family chat
    And the closing message names calendar, email, morning brief, web search, history import, profiles and model choice as needing setup
    And the tour is over

  Scenario: Waits for the owner to do what the step asks
    Other people's talk must not rush the owner past a step.

    Given the bot is a member of the family chat
    And the tour is at the step on answers with sources in the family chat
    When the wife mentions the bot and asks "what is our food budget?"
    Then the bot sends 1 reply to the family chat
    And the tour stays at the step on answers with sources
    When the owner writes "Dinner is at seven"
    Then the bot sends nothing
    And the tour stays at the step on answers with sources

  Scenario: Skips a step and ends when the owner says so

    Given the bot is a member of the family chat
    And the tour is at the step on silent remembering in the family chat
    When the owner sends "/demo next" to the bot in the family chat
    Then the bot sends the tour step on answers with sources to the family chat
    And no model is asked
    When the owner sends "/demo stop" to the bot in the family chat
    Then the bot sends 1 reply to the family chat
    And the reply says the tour is over
    And the tour is over
    When the owner writes "We agreed to keep the food budget at 600 a month"
    Then the message is stored in the memory of the family chat
    And the bot sends nothing

  Scenario: Continues at the same step after a restart

    Given the bot is a member of the family chat
    And the tour is at the step on answers with sources in the family chat
    When the system is restarted
    Then the bot sends nothing
    And the tour stays at the step on answers with sources
    When the owner mentions the bot and asks "what is our food budget?"
    Then the bot sends 1 reply to the family chat
    And the bot sends the tour step on sealed memory to the family chat

  Scenario: Lets only the owner run the tour

    Given the bot is a member of the family chat
    And the tour is at the step on answers with sources in the family chat
    When the wife sends "/demo next" to the bot in the family chat
    Then the reply says only the owner can do that
    And the tour stays at the step on answers with sources
    When the wife sends "/demo stop" to the bot in the family chat
    Then the reply says only the owner can do that
    And the tour stays at the step on answers with sources
    When the wife sends "/demo" to the bot in the family chat
    Then the reply says only the owner can do that
    And the tour stays at the step on answers with sources

  Scenario: Says why it cannot start from the terminal
    A tour that silently does nothing looks like a broken bot.

    Given the assistant is running
    And the owner has added the bot to no group
    When the owner starts the tour from the terminal
    Then the terminal says there is no group to hold the tour in
    And the command fails
    And no tour is started
```

Notes for the story writer:

- "From the terminal" goes through the real command function against the
  world's data root, not a direct insert.
- A reminder set at the reminder step must not fall due inside the walk unless
  the world's clock is advanced.
- The `/demo next` lines do not count replies. A reply needs text: an empty
  one must not be sent.

## In-Session Verification

1. `npm run lint` — gate
2. `npm run typecheck` — gate
3. `npm test` — settles AC-1 to AC-9, and AC-10 for `/help` and usage
4. `npm run lint:features -- --counts` expects `features=12 scenarios=84 wip=0`
5. `git diff --name-status 6629039 -- 'tests/*.feature'` shows only the added
   `guided-tour.feature` — settles AC-9
6. `python3 -m unittest discover -s tests -v` — gate
7. `python3 scripts/validate_repository.py .` — gate
8. `git diff --check` — gate
9. `grep -n -i -E "demo|tour" HOW_TO_USE.md src/paios/cli.ts src/paios/telegram/assistant.ts`,
   then read the hits — settles AC-10
10. Read the imports of the tour module: no synthesis or model provider —
    settles AC-9 with row 21

## Live Smoke Scripts

The owner performs all of these. Preconditions: group privacy is off in
@BotFather; `TELEGRAM_OWNER_ID` is set; the owner has pressed Start in the
private chat with the bot; the voice model and the local model are present.

### Script 1: Start and first four steps — settles AC-1, AC-2, AC-3

1. With the assistant running on the new build, run `./paios assistant demo` —
   expect: no error, and step 1 in the group within about 10 seconds.
2. Write the step 1 example in the group as a new message, without a mention —
   expect: no answer to it, then step 2.
3. Ask the step 2 question with a mention — expect: an answer with a source,
   then step 3 below it.
4. Ask the same question in the private chat — expect: it does not know; step
   4 appears in the group.
5. Ask for the summary as step 4 says — expect: the summary, then step 5.

### Script 2: The rest, with a restart — settles AC-4, AC-5

1. Run `./paios assistant stop`, then `./paios assistant start` — expect: no
   new or repeated step.
2. Set the reminder as step 5 says — expect: a confirmation, then step 6; the
   reminder itself arrives about 10 minutes later (the step asks for 10
   minutes since the first review round, so that a slow model cannot make it
   late).
3. Send a voice message as step 6 says — expect: step 7.
4. Write the numbers, then ask for the chart — expect: an image, then step 8.
5. Ask for the timeline report — expect: an HTML file, then the closing
   message.
6. Write an ordinary sentence in the group — expect: silence.

### Script 3: Skip and stop — settles AC-6

1. Send `/demo@<bot name>` in the group — expect: step 1.
2. Reply to the bot with `/demo next`, and also try `/demo@<bot name> next` —
   expect: the next step each time. Report it if the second form is not read.
3. Run `./paios assistant demo stop` — expect: the terminal says the tour
   ended.
4. Ask a question with a mention — expect: a normal answer and no tour step.
5. Write an ordinary sentence — expect: silence.

## Risks and Open Questions

- The owner has not read the scenario wording. He does so on return.
- If group privacy is on, Telegram delivers no unaddressed message and the
  tour waits at step 1. The step 1 text says what to check.
- Steps 3 and 4 use whichever model serves the chat. With a cloud model chosen
  there, the tour leads the owner to send stored text to it, as normal use
  would. The tour itself calls no model.
- The local model on this machine has no graphics acceleration; answers
  inside the tour can take minutes. The tour waits without a time limit.
- A crash right after a request ends can leave a step open (decision 11).

## Execution

Run by `/execute-staged-build`. After the last task it runs its own review and
validation; neither is a task here. Approving this plan approves the
`Scenario:` titles and `Then` lines in the Test Plan.
