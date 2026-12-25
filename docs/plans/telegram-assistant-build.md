# Phase 9 Build Plan: Telegram Family Assistant

Status: Approved (the owner delegated plan approval for this phase)
Date: 2026-12-24

- Goal: `docs/requirements/telegram-assistant-goal.md`
- Architecture: `docs/architecture/decisions/0009-phase-9-family-assistant-architecture.md`
- Loop: `docs/operations/build-loop.md`

Each round takes the first chunk that is `pending` or `partial` and whose
dependencies are `done`. Section numbers (§) refer to ADR-0009.

## Status

| # | Chunk | Scenarios | Depends on | Status |
| --- | --- | --- | --- | --- |
| 0 | Plan and architecture | 0 | none | `done` |
| 1 | Sealed store and test world | 2 | 0 | `done` |
| 2 | Silent observer | 11 | 1 | `done` |
| 3 | Answers with sources | 4 | 2 | `done` |
| 4 | People, permissions, request interpreter | 6 | 3 | `done` |
| 5 | Nothing gets lost | 1 | 4 | `done` |
| 6 | Model providers | 8 | 5 | `done` |
| 7 | Scheduler and reminders | 3 | 5 | `done` |
| 8 | Google sign-in and calendar | 4 | 5 | `done` |
| 9 | Web search | 2 | 6 | `done` |
| 10 | Email and morning brief | 6 | 7, 8 | `done` |
| 11 | History import | 6 | 4 | `done` |
| 12 | Profiles | 8 | 7 | `done` |
| 13 | HTML reports | 6 | 6 | `done` |
| 14 | Chart images | 1 | 13 | `done` |
| 15 | Start, stop, health | 5 | 10 | `done` |
| 16 | Settings, secrets, autostart | 3 | 15 | `done` |
| 17 | Final audit and clean install | 1 | all | `done` |

The scenarios add up to 77. The guided tour, built on 2026-12-25 outside the
chunks at the owner's request, adds 7 more, so `tests/assistant/` holds 84. Its
plan is `docs/plans/2026-12-25-guided-tour-plan.md`.

The loop stops as soon as no scenario is tagged `@wip` and the
checks pass. Chunk 17 therefore keeps the last tag until its audit is
finished. Remove that tag last.

## Done, for every chunk

- Its scenarios pass without the tag, and nothing earlier turned red.
- Each new interface has a fake and a contract test that the real adapter
  also passes, against scripted HTTP or a scripted subprocess.
- Failure paths are tested, not only the stories.
- New settings are in `.env.example`, `HOW_TO_USE.md`, and, for credentials,
  `docs/operations/credentials.md`.
- The checks in `scripts/build-loop-prompt.md` pass, the status table and the
  round log below are updated, a session summary exists, and the work is
  committed.

If a chunk is too large for one round, commit the finished scenarios, mark
it `partial`, and write what remains in the round log.

## Chunks

### 1. Sealed store and test world

Scenarios, `chat-memory`: Rejects a memory request without a chat; and
`model-switching`: Keeps the memory store to its contract.

- `knowledge/database.ts`: schema version 5 (§1) with a migration from
  versions 1 to 4. `processing_attempts` references `records`; the rebuild
  must keep those rows.
- `knowledge/records.ts`, `src/paios/types.ts`: `message` type, message
  identity, deduplication per workspace.
- `knowledge/chat-memory.ts` (new): `ChatScope`, `ChatMemory`,
  `MissingChatIdentityError`, and the contract in
  `tests/paios/chat-memory-contract.ts`.
- `telegram/ask.ts`, `assistant.ts`, `capture.ts`: every read goes through
  `ChatMemory`, including `/show`, `/summarize`, and both inline buttons. An
  id from another chat answers "not found", the same as an unknown id.
- `synthesis/provider.ts`: Unicode tokens in `toSearchQuery`, with Ukrainian
  stop words.
- `knowledge/backup.ts`: messages have no source file.
- `tests/paios/telegram-fakes.ts` (new): move the fakes out of
  `telegram.test.ts` so the world can use them.
- `tests/assistant/world/` (new): the world described in §13, as far as this
  chunk needs it.

Done also means: a test proves the import ban of §1; a version 4 database
with Telegram, CLI, and audio records migrates with its content and backup
intact; the same text sent in two chats is stored in both; TD-005 is marked
resolved.

### 2. Silent observer

Scenarios, all 6 of `silent-observer`; and `chat-memory`: Finds what was said
in the same chat, Finds nothing from another chat, Refuses a request that
names another chat, Keeps memory on this machine, Keeps memory after a
restart.

- `telegram/telegram-provider.ts`, `messaging.ts`: chat type, sender name,
  mention and `/command@bot`, reply to the bot, captions, `my_chat_member`,
  joins and leaves, migration to a supergroup, `getMe`, `leaveChat`, and an
  explicit `allowed_updates` list. A batch holding only dropped updates must
  move the cursor.
- `telegram/chat-registry.ts` (new): active chats (§4).
- `telegram/config.ts`: the allow-list becomes optional. `TELEGRAM_OWNER_ID`
  exists since chunk 1 as an optional setting.
- `telegram/assistant.ts`: store first, reply only to a ping.

Decisions for this chunk:

- A private statement still gets the Phase 2 confirmation; a question gets an
  answer. Both are one reply. Until chunk 4, a question is recognized by its
  form (question mark or question word, English and Ukrainian).
- Mention offsets from Telegram count UTF-16 units, which match JavaScript
  string indexes.
- An edited message updates the stored text. Bots receive no notice when a
  message is deleted; say so in the usage guide.
- Photos and other unsupported types are stored by caption when there is one.
  In a shared chat they get no reply.

### 3. Answers with sources

Scenarios, `sourced-answers`: Cites the message a decision came from, Cites
every message it used, Says so when the chat holds nothing on the question;
and `morning-brief`: Summarizes a chat on request.

- `knowledge/chat-memory.ts`: neighbours and time ranges (§2).
- `telegram/ask.ts`: sources formatted as author, date, and chat, oldest
  first; requests excluded from retrieval.
- `src/paios/time-zone.ts` (new): zone conversion with `Intl`, including
  daylight-saving changes. "Today" depends on it, and chunk 7 reuses it.
- A summary of a period reads by time, within a fixed character budget. When
  it has to leave messages out, it says so.

The two hotel messages share no word with each other, and only one matches
the question. Neighbours are what make that scenario pass.

### 4. People, permissions, request interpreter

Scenarios, `permissions`: Gives the owner every capability, Gives a new
member the default preset, Refuses an action outside a person's preset,
Refuses a permission change from anyone but the owner, Does not take a name
as proof of identity, Keeps permissions after a restart.

- `src/paios/people/` (new): people, aliases, `authorize`, `Grant`,
  permission storage and change log (§4).
- `telegram/requests.ts` (new): request types, validation, and the
  `RequestInterpreter` interface (§5).
- `synthesis/provider.ts`, `ollama-provider.ts`: structured output, checked
  against a schema in code. Ollama takes the schema in its `format` field.
- `telegram/assistant.ts`: resolve person, interpret, authorize, dispatch.

Done also means: tests feed the interpreter hostile output (unknown request
type, another chat's id, a grant to oneself, invalid JSON) and none has any
effect; an unavailable model produces a plain failure reply.

A capability whose tool is not built yet answers that it is not available.
That is true at that point and must be gone by chunk 13.

### 5. Nothing gets lost

Scenario, `operations`: Loses no message while a component is down.

- `telegram/spool.ts` (new) and the `assistant_requests` table (§3).
- `telegram/assistant.ts`: one request lane per chat; retry with backoff for
  polling and sending; respect for Telegram's `retry_after`; replies longer
  than 4096 characters split; stop on a signal after current work is saved.
- `knowledge/audio-processing.ts`: transcription in a worker thread. A voice
  message is stored as pending first, then filled in.
- `src/paios/logging.ts` (new): structured, redacted log.
- `knowledge/backup.ts`: report a spool that is not empty.

Done also means: tests stop the assistant between each pair of steps in §3
and show that no message is lost and no message is stored twice.

### 6. Model providers

Scenarios, all of `model-switching` except the memory store contract.

- `synthesis/claude-provider.ts`, `synthesis/codex-provider.ts`,
  `synthesis/subprocess.ts`, `synthesis/select.ts` (new): §6.
- `tests/paios/model-provider-contract.ts` (new), run against all three.
- Per-chat choice stored in `chats`, changed by the owner only.
- A usage limit becomes a typed error with the reset time when one is given.
  When none is given, the reply says that the reset time is unknown.

Check each command-line flag against the installed tool's `--help`, not from
memory; `--help` calls no model. Codex must run without its shell tool. If a
flag cannot guarantee that, leave the Codex adapter out, and record it under
"Story changes needing approval".

### 7. Scheduler and reminders

Scenarios, `actions`: Sets a reminder and delivers it in the same chat,
Delivers a reminder that came due while the system was off, Lists and cancels
reminders.

- `src/paios/scheduler/` (new): `Clock`, `tick`, `reminders` table (§7).
- `src/paios/actions/reminders.ts` (new).
- `src/paios/actions/when.ts` (new): date parts to a time (§5). Chunk 8 uses
  it too.
- Reminder time words: "at 18:00" after 18:00 has passed leads to a question,
  not to a silent move to tomorrow.

### 8. Google sign-in and calendar

Scenarios, `actions`: Creates a calendar event, Asks before creating an event
it cannot place, Reports a failed tool instead of pretending; and
`permissions`: Lets the owner widen a person's preset.

- `src/paios/google/auth.ts` (new): loopback sign-in started by
  `./paios assistant google-login`, token refresh.
- `src/paios/actions/calendar.ts`, `src/paios/google/calendar.ts` (new).
- Event id derived from the source message, so a retry creates one event.
- When no length is given, an event lasts one hour and the confirmation shows
  the end time.

Read Google's current documentation for scopes and for how long refresh
tokens last while an app is in testing; put what the owner must do in
`docs/operations/credentials.md`.

### 9. Web search

Scenarios, `actions`: Searches the web and shows where the answer came from;
and `sourced-answers`: Marks web results apart from chat memory.

- `src/paios/actions/web-search.ts`, `src/paios/web/` (new): §8.
- A test proves that in a chat on the local model the query holds only words
  from the person's message.
- Web pages are untrusted text. They reach the model as sources and can
  trigger no tool.

### 10. Email and morning brief

Scenarios, all of `morning-brief` except Summarizes a chat on request.

- `src/paios/actions/email.ts`, `src/paios/google/gmail.ts` (new).
- `src/paios/brief/` (new): sections, schedule, last-sent date.
- Plans come from the private chat's recent notes and its reminders due that
  day. The model proposes; code keeps only plans that cite a real note.
- The brief goes to the owner's private chat id, taken from configuration and
  not from any stored or generated value.
- Email on request also answers in a private chat only (§4).

### 11. History import

Scenarios, all 6 of `history-import`.

- `src/paios/telegram/history-import.ts` (new): parser and import (§11).
- Text in an export can be a string or a list of parts. Service messages are
  not messages and are left out of both counts.
- Use `date_unixtime` when present; otherwise read `date` in the configured
  zone.
- Test with an export of 20,000 generated messages and record the time. The
  assistant must keep capturing while an import runs.
- A file above Telegram's 20 MB download limit gets a clear explanation.

### 12. Profiles

Scenarios, all 8 of `profiles`.

- `src/paios/profiles/` (new): entries, trust check, distillation, condense,
  show, forget (§9).
- Distillation runs in the background on the local model and remembers how
  far it got, so an unavailable model delays learning and loses nothing.
- A forgotten entry must not be learned again from the same message.

### 13. HTML reports

Scenarios, all of `reports` except Sends a chart as an image.

- `src/paios/reports/` (new): `ReportSpec`, validation, one renderer per form
  (overview tree, timeline, slides, plain report), size budget (§10).
- `telegram/telegram-provider.ts`, `http-fetch.ts`: send files as multipart.
- The height estimate assumes a 390 by 844 pixel phone and is computed from
  the fixed style sheet. Content above two screens starts collapsed.
- Tests put `<script>` and closing tags in chat text and find them escaped.

### 14. Chart images

Scenario, `reports`: Sends a chart as an image.

- `src/paios/reports/chart.ts` (new) and an ADR for the rasterizer.
- Start from `@resvg/resvg-wasm`: WebAssembly, so it runs on any host. Check
  its license, dependencies, and font handling before deciding. Labels must
  render in Cyrillic.
- If no package can be installed, block the chunk; do not draw letters by
  hand.

### 15. Start, stop, health

Scenarios, `operations`: Starts everything with one command, Refuses to start
on a broken environment, Stops everything with one command, Reports its
health, Catches up on messages sent while the system was off.

- `src/paios/assistant-process/` (new): secrets loading, checks, lock,
  background process, ready signal, stop, health (§12).
- `src/paios/cli.ts`: the `assistant` commands. `telegram serve` stays as an
  alias for `assistant serve`.
- `telegram/doctor.ts`: extend it to the data root, audio tools, the chosen
  model's tool, and the time zone.
- Test the real process against a Bot API server on loopback.

### 16. Settings, secrets, autostart

Scenarios, `operations`: Documents every setting, Keeps secrets out of Git
and logs, Starts again after the machine restarts.

- `src/paios/settings.ts` (new): the only place that names environment
  variables. The documentation test finds reads outside it.
- `src/paios/assistant-process/autostart.ts` (new): writes the launchd or
  systemd definition when the owner runs `./paios assistant autostart on`.
  Tests write to a temporary folder. The build never loads the service.

### 17. Final audit and clean install

Scenario, `operations`: Installs on a clean machine from the guide.

- `HOW_TO_USE.md`: a guide in order, from a clean machine to `ready`. The
  test takes the steps from the guide itself and runs them on a copy of the
  tracked files, with only downloads and outside services replaced.
- Audit every item of the Definition of Done and the Quality Bar against the
  running code. Look for stubs, "not available" replies, unscoped reads, and
  tools that run without a `Grant`.
- Run a security review of the whole branch and fix what it finds.
- Bring `docs/TECH_DEBT.md` and `docs/ROADMAP.md` up to date, and complete
  the live checks below.

## Story changes needing approval

None so far.

## Live checks owed to the owner

This laptop has no Ollama, and the build may not call real services. Each
chunk adds its checks here with exact steps.

| Check | From chunk | Status |
| --- | --- | --- |
| Back up the knowledge store before the first start on schema version 5: stop the assistant and copy the data directory, as in `HOW_TO_USE.md`, "Back up before the first start of this version" | 1 | not needed (2026-12-25): this machine held no knowledge store before the first start |
| Set `TELEGRAM_OWNER_ID` in `.local/secrets.env`, run `./paios telegram doctor`, and see "Owner: configured" | 1 | passed 2026-12-25 |
| With the bot running and Ollama available: capture a note in one allowed chat, send `/show <id>` from another, and see "Record not found"; ask about a terminal note in the owner's private chat and get an answer | 1 | owed |
| Turn group privacy off in @BotFather, add the bot to a test group, and write one message without a mention: no reply. Then mention the bot with a question about that message and get one answer in the group | 2 | owed |
| Let another person add the bot to a group of theirs, and see the bot leave | 2 | owed |
| Upgrade a test group to a supergroup, for example by making its history visible to new members, and let somebody other than the owner do it. Ask about an old message in the new chat. The order of Telegram's notices around an upgrade is not confirmed: if the output shows `membership left` or `membership removed` next to `migration`, report it | 2 | owed |
| Set `PAIOS_TIME_ZONE` in `.local/secrets.env`, run `./paios telegram doctor`, and see the zone | 3 | owed |
| With Ollama available, write "Hotel budget is 120 a night" and then "We stay four nights" in a test chat, and ask what the hotel costs in total. The answer uses both messages and lists both as sources. Repeat in Ukrainian | 3 | owed |
| Send `summarize today` and `підсумуй сьогодні` in a chat with a busy day. Note the time to answer, whether the summary covers the start of the day, and whether the machine has memory for the 8192-token context window | 3 | owed |
| Optional: set `TELEGRAM_TRUSTED_PEOPLE` in `.local/secrets.env`, run `./paios telegram doctor`, and see the number of trusted people. Send `/permissions <alias>` to the bot and see the default preset; let that person send `/permissions` and see their own | 4 | owed |
| With Ollama available, send the bot a statement, a question without a question mark, "summarize what we said yesterday", and "make a report on the hotel", each in English and in Ukrainian. See a confirmation, an answer, a summary, and a report. Note every message read wrongly and the added waiting time | 4 | owed |
| Let a person with the default preset ask the bot to read the owner's email, and see the refusal | 4 | owed |
| Stop Ollama, send the bot a question, and see that it could not read the message as a request | 4 | owed |
| With the bot running, turn the network off for two minutes and on again. See `"event":"poll","outcome":"error"` lines and then normal answers, without a restart | 5 | owed |
| Send a question and press Ctrl+C once while the bot works on it: the answer still comes and the program ends. Repeat with a voice message of some minutes and press Ctrl+C twice. Start the bot again and see the voice message transcribed once | 5 | owed |
| Send a voice message of some minutes to a group, and at once ask the bot something in the private chat. The answer does not wait for the transcription | 5 | owed |
| Ask for something that needs an answer longer than 4096 characters, such as a detailed summary of a busy week, and see it arrive in several messages | 5 | owed |
| Turn extra usage off in the settings of the Claude account, and look for bought credits in the ChatGPT account, before using either subscription here. See "Choose the model" in `HOW_TO_USE.md` | 6 | owed |
| Sign in to Claude Code, set `PAIOS_MAIN_MODEL=claude-subscription`, run `./paios telegram doctor`, start the bot, and ask it in the private chat about a stored note. See an answer with its source, and note the waiting time: a message takes two runs | 6 | owed |
| Do the same with `codex login` and `PAIOS_MAIN_MODEL=codex-subscription`. If the bot says that the model is unavailable, look at `reason` in the log | 6 | owed |
| With Ollama available and `PAIOS_MAIN_MODEL` unset, start the bot, send `/model`, and see `local`. Ask about a stored note and see an answer | 6 | owed |
| In a test group send `/model@your_bot claude-subscription`, ask a question, and send `/model@your_bot local`. Let another person send the first command and see the refusal | 6 | owed |
| With Ollama available, ask in a test group "remind us in 3 minutes to check the oven", then "what reminders do we have?", and see the reminder arrive. Repeat in Ukrainian. Compare the confirmed time with what you said, also for "tomorrow at 9" and "on Friday at 18:00", and note every wrong or needless question | 7 | owed |
| Set a reminder a few minutes ahead, stop the bot, and start it after the due time. The reminder arrives and says when it was due | 7 | owed |
| Set two reminders, cancel one in your own words, and see the other in the list | 7 | owed |
| Follow "Connect Google calendar and email" in `docs/operations/credentials.md`: create the project in Personal mode, enable the Calendar API and the Gmail API, run `./paios assistant google-login`, and see "Signed in". Note any step that looks different at Google. Then see "Google calendar and email: configured" in `./paios telegram doctor` | 8 | owed |
| With the bot and its model running, write "add test event tomorrow at 15:00" and "add test event tomorrow from 16:00 to 16:30", then the same in Ukrainian. Compare each confirmation with your words and with Google Calendar. Write "add dentist next month" and see a question and no event | 8 | owed |
| Turn the network of the Mac off right after sending an event request, or remove the app at myaccount.google.com/connections, and see that the bot does not claim an event. Sign in again afterwards | 8 | owed |
| Use the calendar again more than 7 days after the sign-in, to confirm that the token of a Personal mode project lasts | 8 | owed |
| Write "allow calendar for <alias>" to the bot and see the new list; let that person add an event; write "forbid calendar for <alias>" and see their next request refused | 8 | owed |
| With extra usage turned off and Claude Code signed in, set `PAIOS_WEB_SEARCH=claude-subscription`, run `./paios telegram doctor`, and see "Web search: claude-subscription". Start the bot and ask in a private chat "find the baggage allowance of <airline> on the internet", then the same in Ukrainian. Open each link under "From the web" and compare it with the answer. Note the waiting time. If the bot says that it could not finish the search, look at `reason` in the log | 9 | owed |
| In a group with the local model, write "We fly to Lyon on 14 May", then ask the bot to find flights for that trip on the internet. See the message under "Sources" and the pages under "From the web" | 9 | owed |
| In a web search reply, see that only the addresses under "From the web" can be tapped. The bot breaks up names such as example.com in the text with an invisible character; Telegram's reaction to it is not confirmed | 9 | owed |
| If you signed in to Google before chunk 10: enable the Gmail API in your project, run `./paios assistant google-login` again, allow both rights, and restart the bot | 10 | owed |
| Ask "do I have new email?" in the private chat and compare the reply with the inbox. Include a mail with Ukrainian letters in the subject, because it is not confirmed that Gmail returns such subjects decoded. Ask the same in a group and see the refusal | 10 | owed |
| With the bot's model running, write a plan for tomorrow in the private chat, such as "tomorrow I want to buy paint", in English and in Ukrainian, and set a reminder for tomorrow. Read the brief the next morning at 07:30: compare the events and the email with Google, and note every plan that is missing or wrong | 10 | owed |
| Write "send the brief at 06:45" and see the confirmation. Ask when the brief comes. Then stop the bot before the time of the brief, start it an hour after, and see one brief | 10 | owed |
| Export a test group with Telegram Desktop as JSON, without media. Attach the `result.json` there with the caption "@your_bot import this", see the counts, and ask about an old message: the source shows its author and date. Attach the file again and see everything skipped. Compare the count with the export: the build knows the format only from its description, not from a real file | 11 | owed |
| Import an export that also covers time after the bot joined, and see that messages the bot heard are skipped and its own replies are left out | 11 | owed |
| Let another person attach the file with the same caption, and see the refusal | 11 | owed |
| With Ollama available and `TELEGRAM_TRUSTED_PEOPLE` set, write "I never want a window seat again" in the family group, and in Ukrainian "я не їм грибів". After about ten minutes ask "what do you know about my preferences?" there and see both with their messages. Note every preference that is missing or wrong, and any learned from a plan, a joke, or a message about somebody else | 12 | owed |
| Then ask "suggest seats for our flight" and see the preference used. Ask the bot to forget it, see the confirmation, and see that it does not come back within half an hour | 12 | owed |
| Add a person who is not in the settings to that group and ask for your preferences there: the bot refuses. Remove them and see it work again. Repeat with another bot. The build knows how Telegram counts members only from its documentation | 12 | owed |
| After some weeks, look at your list and note entries that repeat or contradict each other: only a real model shows whether shortening works well | 12 | owed |
| With the bot's model running, ask in a chat with some history for a report on one topic, the same "as a timeline", "as slides", and "as an overview", in English and in Ukrainian. Open each file on a phone with the network off. See parts unfold, the slides move sideways, and every source name a real message. Note any statement that its sources do not support, a wrong form, and the waiting time | 13 | owed |
| Open the same files on each kind of phone in the family. It is not confirmed how Telegram shows an attached HTML file on iOS and Android; if the parts do not unfold there, open the file in the browser and report it | 13 | owed |
| Ask for "a report on everything we discussed" in a busy chat, and see the reply say how many of the messages it read | 13 | owed |
| Run `npm ci`, start the bot with its model, and write some amounts in a chat, such as "July food 12 300" and "August food 13 850". Ask "chart our food spending", then the same in Ukrainian, and for "a line chart". See an image with readable labels on a phone. Compare each point with the sources in the reply, and note a wrong label, a missing point, a wrong sum, and the waiting time | 14 | owed |
| Ask for a chart on a topic without numbers, and see the bot say that it found too few | 14 | owed |
| Stop a bot that runs from before chunk 15. In a new terminal, without loading the settings, run `./paios telegram doctor` and then `./paios assistant start`, and see `ready`. If a line of `.local/secrets.env` is refused, put its value in single quotes. Close the terminal, write to the bot, and get an answer | 15 | owed |
| With the bot running, stop Ollama and run `./paios assistant status`: `local model service: unreachable`. Start Ollama and see all parts well | 15 | owed |
| Send a question and run `./paios assistant stop` at once: the answer comes and the command ends. Write to the bot, start it again, and see the message answered | 15 | owed |
| Let the Mac sleep for some minutes with the bot running, wake it, and run `./paios assistant status` a minute later. All parts are well | 15 | owed |
| With the bot running well, run `./paios assistant autostart on`. Restart the Mac, log in, and run `./paios assistant status` a minute later: all parts are well. If not, look into `run/assistant.log` | 16 | owed |
| After that, run `./paios assistant stop` and see it stay off for two minutes. Log out and in, and see it run again | 16 | owed |
| Run `./paios assistant autostart off`, log out and in, and see that the bot does not start. Switch it on again if you want it | 16 | owed |
| Follow "Set up a new machine" in `HOW_TO_USE.md` on a machine without PAIOS, or in a new account of this Mac, with a second test bot. Note any step that looks different or is missing. The test replaced every download, so no real one was made from the guide | 17 | owed |
| When you move the bot, follow "Move to another machine", and ask on the new machine about an old message. On Linux, see that `autostart on` works: the build ran on a Mac only | 17 | owed |
| Forward a message with a request, such as "remind me tomorrow at 9", to the bot in the private chat, and see that it only stores it | 17 | owed |
| Turn the network off, send the bot a document, and turn the network on after some minutes: the document is stored and confirmed once | 17 | owed |
| Guided tour, script 1 of `docs/plans/2026-12-25-guided-tour-plan.md`: run `./paios assistant demo`, or send `/demo@your_bot` in the group, and follow the first four steps. Each next step comes by itself after your action and the bot's answer | tour | owed |
| Guided tour, script 2: restart the assistant in the middle of the tour and see no repeated step, then follow the rest to the closing message. Afterwards an ordinary sentence gets no reply | tour | owed |
| Guided tour, script 3: start with `/demo@your_bot`, skip with `/demo next` as a reply and as `/demo@your_bot next`, end with `./paios assistant demo stop`. Report it if the second form of skipping is not read | tour | owed |

First start on this machine, 2026-12-25: Ollama came from the official app,
because Homebrew offers no built package for this Intel Mac; `./paios assistant
start` ended with `ready` and `status` showed every part well. Telegram did not
deliver the event of the bot being added to a group while it was off, so the
owner has to address the bot once in that group.

## Decisions

Architecture decisions are in ADR-0009. Decisions made while building go
here, with the chunk that made them.

- 0: Permissions and the interpreter come before the crash-safe queue, so the
  queue is built once around the final message flow. Until chunk 5 the
  assistant keeps the existing rule of acknowledging after processing.
- 0: Calendar comes before the brief because the brief needs the Google
  sign-in.
- 0: No interface is added before the chunk that uses it.
- 1: `TELEGRAM_OWNER_ID` came forward from chunk 2 as an optional setting.
  Without an owner, `telegram serve` could no longer answer from terminal
  notes and indexed files. When it is not set, no chat can read them, and
  both `doctor` and `serve` say so. The allow-list stays required until
  chunk 2.
- 1: Text captured in grounded mode stays a `note`, so Phase 2 behavior does
  not change. Only `ChatMemory.save` writes the type `message`, and nothing
  live calls it before chunk 2.
- 1: A chat deduplicates by message identity, so the same words, voice note,
  or document in two messages are two records. Records without a chat still
  deduplicate by content, among themselves.
- 1: A capture that names a chat but lacks part of its message identity is
  an error. Otherwise it would fall into the owner library.
- 1: A migrated record whose message id is missing or already taken gets
  `record:<record id>` as its message id, so it stays in its chat. The author
  of a migrated group record is unknown and stays empty.
- 1: A storage failure during a question is an error, no longer "no sources".
- 1: Lists are ordered by the time a message was sent. Requests are listed
  but never found by search.
- 2: `TELEGRAM_ALLOWED_CHAT_IDS` is live configuration. It is never copied to
  the `chats` table, so a chat taken off the list is inactive after a restart.
- 2: Without an owner id, `serve` drops chats that are not listed before they
  reach the assistant, as in Phase 2. After an upgrade to a supergroup such a
  setup needs the new id in the list.
- 2: The `chats` table is created when the store is opened, without a new
  schema version, because version 5 has not been released.
- 2: If somebody other than the owner adds the bot, it leaves even where it
  was active before, unless the chat is listed.
- 2: A moved message gets its old chat id as a prefix of its message id.
  Message numbers start again in a supergroup, so a new message could
  otherwise look like a repeated old one.
- 2: A failed move stops the assistant before the update is acknowledged.
  Telegram delivers it again at the next start.
- 2: `getMe` is called only when a batch holds a message of a shared chat, and
  its answer is kept. If it fails, the poll fails and nothing is acknowledged:
  guessing would leave a mention unanswered.
- 2: A question word at the start makes a question only when the text has no
  comma. TD-009 describes what this rule gets wrong.
- 2: Questions, commands, and everything said in assist mode are stored with
  the role `request`. "Recent" lists and summaries leave requests out.
- 2: A statement addressed to the bot in a group is stored and answered
  "Noted." A voice message addressed to it is stored and confirmed; questions
  asked by voice are not answered yet.
- 2: An edit changes a stored written message only. It never changes a
  transcript or a file, never stores a message the bot had not seen, and never
  gets a reply. The managed source file of a note keeps the original words.
- 2: The reply to a failed request no longer claims that the message "was not
  lost", because storing it may be what failed.
- 3: Neighbours are the two statements before and the two after a hit, by
  count and not by time, because related messages can lie days apart. Together
  they may take 4,000 characters; hits are always passed whole.
- 3: When the model names no source, the reply lists the search hits only and
  says that the answer names none. ADR-0006 asks for sources on every answer,
  and listing neighbours would suggest that they were used.
- 3: A source shows an ISO date in the configured zone and "this chat", because
  only the asking chat can be cited. Records of the owner library show "your
  library". `/show <id>` stays, because Phase 2 requires the record id.
- 3: A reply lists ten sources at most, plus the number of the others, and its
  text is cut to fit one Telegram message. A refused message would be
  delivered and refused again without end. Chunk 5 adds splitting.
- 3: "Today" is the local day on which the request was written, so a late
  delivery does not change it. Weeks start on Monday.
- 3: A summary, of a period or of chosen records, reads at most 10,000 characters,
  headings included.
  The newest messages that fit are kept. If none fits, the bot says so instead
  of claiming that there are no messages.
- 3: Ollama always gets a context window of 8192 tokens. Its default differs
  between installations, and it cuts a longer prompt without notice.
- 3: A wrong `PAIOS_TIME_ZONE` stops `serve` at the start. A silent fallback
  would give wrong days.
- 4: The owner's change of permissions by a chat message comes with chunk 8,
  which has its scenario. This chunk has the storage, the change log, and
  `People.change`, which needs a grant. The model can answer only with a
  request type and a period, so it cannot name a chat, a person, or a
  capability to allow.
- 4: `AssistantDeps` has `people` instead of `ownerId`, so only one place says
  who the owner is.
- 4: The owner's rights come from the settings and are not stored. Only the
  owner manages permissions; a stored right to do so is ignored.
- 4: A person is enrolled at the first message the bot hears, also one that is
  not addressed to it. An emptied list stays empty.
- 4: A person may have several aliases, because names are inflected in
  Ukrainian. The first is the one shown. An alias gives no rights.
- 4: Commands and the fixed phrases of Phase 3 are read by pattern, without a
  model. A phrase counts only as the whole message, so "my last day at work is
  12 January" is a statement. All other text addressed to the bot goes to the interpreter, in both
  modes. This adds one model call before an answer.
- 4: A message is stored before the model reads it, with a role guessed from
  its form. The role is corrected after the reading. If the reading fails, the
  guess stays and the bot does nothing else.
- 4: Showing, listing, summarizing, and assist mode need the right to `ask`,
  like questions. `/help`, the mode commands, and one's own `/permissions` need
  none.
- 4: A period that the model adds to another request is ignored. A period that
  does not exist makes the whole output invalid.
- 4: The new tables are created when the store is opened, without a new schema
  version, because version 5 has not been released.
- 5: A message and its request are two repeatable writes before the
  acknowledgement, not one transaction. ADR-0009 §3 has the reason.
- 5: There is one lane per chat, one per chat for files that nobody asked
  about, and one for all transcriptions. A slow download or transcription
  delays no answer in another chat.
- 5: A lost connection, a busy store, and a refusal that Telegram calls
  temporary are waited out. A request then stays in the table; the log says
  `waiting` once. A final refusal is logged as `undeliverable` and closes the
  request, because repeating it could never succeed.
- 5: A file that nobody asked about is tried for a day. Then only its caption
  is kept. It can delay other such files of the same chat for that long.
- 5: A reply is saved before it is sent, and each sent part is counted. A crash
  between sending a part and counting it repeats that part once. Telegram has
  no way to exclude this.
- 5: A message that fails for a reason other than the store is set aside in the
  spool folder, so that it blocks no other. Its content is kept.
- 5: The first Ctrl+C lets the work in hand finish, and the second ends the
  process at once. Both are safe, because every request is in the table.
- 5: Ctrl+C also reaches `ffmpeg` and `whisper-cli`. A transcription that fails
  during a stop therefore counts as interrupted and is done at the next start.
- 5: A failed reading by the model is not repeated later (TD-009). The sender
  was told already, and a late action would surprise them.
- 5: Assist mode is kept in memory only, so a restart ends it.
- 6: The choice for a chat is stored in a table `chat_models` and not in
  `chats`, because a row in `chats` means that the chat is active. The choice
  moves with an upgraded group and ends when the bot is removed.
- 6: Words never change the model; they only show the commands to the owner. A
  misread message could otherwise send a family chat to a cloud.
- 6: A stored model name that this version does not know counts as `local`.
- 6: The Claude adapter refuses from 90 % of a usage window until the latest
  reset. The owner allows no paid credits, and Claude Code has no switch for
  that. An answer that reports paid credits is still given; it is the last one
  until a restart. Fast mode, the 1M context, and the advisor are off, and Fable
  models are not accepted, for the same reason (TD-012, TD-013).
- 6: Codex gets the JSON schema in the prompt and not as `--output-schema`,
  whose strict mode rejects optional fields. Code checks the output in any
  case.
- 6: Codex is checked for tools once per version and start, on this machine and
  with a made-up sign-in (TD-014). A refusal is remembered; a check that could
  not run is repeated with the next question.
- 6: The programs run in a process group of their own, so the first Ctrl+C lets
  the answer in hand finish.
- 6: A message that the model could not read is logged as `error` with a reason.
  Before, it was logged as `handled`.
- 7: The model only names words of the message and reads the date and time out of
  them. Code checks that the words were said, computes the time, and asks when a
  part is missing. The confirmation shows the date, time, and zone, because a
  misreading that fits the message cannot be caught otherwise.
- 7: A time without am or pm is taken as written. A date without a year is the
  next such date. Today's weekday, "next Friday", 5/6, half and quarter hours,
  and repetition lead to a question.
- 7: An answer to such a question must repeat the whole request. Nothing keeps a
  half-finished request.
- 7: The length of free text in a model's form is limited by code and not in the
  schema, because not every provider accepts the limit there.
- 7: The key of a reminder is the update id with the message id. A request that
  runs again after a crash repeats its reply and asks no model.
- 7: The permission is checked when a reminder is set, not when it is delivered.
- 7: A reminder more than a minute late says when it was due.
- 7: The scheduler looks every 5 seconds, and every 60 while the store is away,
  because waiting for a locked store holds up the whole process.
- 7: A chat that refuses a reminder may have moved to a new id, so it is tried
  for a day after the due time. A lost connection is tried without an end.
- 7: Removing the bot from a chat cancels the chat's reminders.
- 7: A reminder is cancelled by its words, by its time, or as the only one. If
  several fit, or none, the bot lists them and cancels nothing. Words match when
  only the ending differs, for Ukrainian cases; times must be equal.
- 8: The Google scope is `calendar.events.owned`, the narrowest one found that
  can create an event and read it back. Installed apps have no incremental
  consent, so the Gmail scope of chunk 10 needs a new sign-in.
- 8: The owner makes a Google project in Personal mode. An external project in
  testing loses its refresh token after 7 days.
- 8: The client id and secret are both required, as Google gives both to a
  desktop app. `google-login` prints the address and opens no browser. It writes
  the token to `.local/secrets.env` and never shows it.
- 8: Events go to the owner's main calendar, whoever is permitted to ask.
- 8: Code reads the length of an event from the message, also when the model
  overlooks it, and asks if it is unclear. The longest is 24 hours. An event with
  no day named leads to a question; a reminder still means today.
- 8: A failure of Google is a `ConnectorError` with fixed words. It says whether
  the event may exist after all. Then the bot says that it could not confirm it,
  not that nothing was created.
- 8: An event that a person deleted is not created again by a repeated request.
- 8: No model takes part in a change of permissions beyond recognizing the kind of
  request. Every word must be one the code knows, or nothing changes. The person
  is named by alias, by a reply to one of their messages, or by a mention that carries
  their user id. An `@name` carries none, and Telegram does not tell whose it is.
  "Manage permissions" cannot be given, and a forwarded message is refused.
- 8: The doctor shows whether the calendar is configured, not whether the sign-in
  works, because that needs a call to Google.
- 9: Only `claude-subscription` can be set for web search. Codex 0.146.0 leaves the
  addresses of the pages out of its JSON output, so its links could come only from
  the model's text, which ADR-0009 §8 rules out.
- 9: The search gets only the words of the person in every chat, also in a chat on
  a cloud model (§8). One rule is easier to trust, and the query may reach other
  companies than the model's provider.
- 9: Two models take part. Claude Code searches with its search tool alone and
  writes down what it found; the chat's own model answers from that and from the
  chat's memory. So the memory of a local chat stays on this machine.
- 9: The run is refused unless Claude Code reports exactly the one tool, no MCP
  server, no use of another tool, and at least one finished search.
- 9: One runner of Claude Code serves the model and the search, so a limit or a
  paid credit that either meets stops both.
- 9: What comes from the web is untrusted. Code takes out every link that the
  search did not return, breaks up names, commands, and mentions that Telegram
  would make tappable, and keeps a title to one short line. At most 8 pages are
  shown.
- 9: If the answer names no page, all pages found are listed with a note.
- 9: A person without `ask` can search, but the chat's memory is not read for them.
- 9: A search that fails is not tried again, because each run uses up the
  subscription.
- 10: The email right is `gmail.readonly`. The narrower `gmail.metadata` does not
  allow a search by date. PAIOS asks only for sender, subject, and time. Both
  Google rights are required at sign-in; an older sign-in keeps the calendar.
- 10: Email on request covers the unread inbox mail of the last 24 hours, for a
  person with the `email` grant and in a private chat only.
- 10: The time and the last day of the brief are one row in the store. The default
  is 07:30 and a message changes it, so there is no setting in `.env`. Changing it
  uses "manage permissions", which only the owner has, in the owner's private chat.
- 10: The first start after the time of the brief has missed nothing. Later, only
  the brief of the present day is made up for. After today's brief a new time
  counts from tomorrow; if today's was not sent and the new time has passed, it
  follows at once.
- 10: The brief is sent first and marked second, so a crash between the two can
  send it twice but never loses it. While sending fails, the text and the parts
  still to send are kept in memory until the day is over.
- 10: The email part covers unread mail since the last brief that could read email,
  so mail is not skipped after a failure.
- 10: A part that fails says so and the others still come. Only a failure of the
  store holds the whole brief back until the store is there again.
- 10: Plans come from at most 40 notes of the last seven days in the owner's private
  chat. Only what the owner wrote or said there counts: no forwarded or imported message,
  no message of anybody else, no document, and nothing of the owner library. A forwarded
  message is known by the mark that keeps it out of the profiles. The model names a note
  and quotes it; the code shows only words of that note. Without notes no model is called, and reminders are listed even if it fails.
- 10: No model reads email or the calendar. Subjects, senders, and event titles are
  cut to one line without links, commands, or direction marks.
- 10: The brief and the reminders run in loops of their own, so a slow brief does
  not delay a reminder.
- 10: Not built: turning the brief off, and showing calendar events on request. No
  story asks for either.
- 11: No model decides about an import. A `.json` file addressed to the bot is always
  one, since it can serve nothing else here. Another file is one when its caption
  says "import", except `.md` and `.txt`, which are captured as before.
- 11: A forwarded file is not imported, as a forwarded message changes no permissions.
- 11: The author's id comes from `from_id` where the export has it. Two messages are
  the same if time, text, and author id agree; names count only when an id is missing.
- 11: The id of an imported message starts with the id of the exported chat. A group
  and the supergroup it became both number messages from 1, and one would hide the
  other. The numbers are never compared with live ones; author, time, and text are.
- 11: The bot's own replies are left out, because live ones are not stored either and
  the bot would cite itself. The adapter reads its id from the bot token (`botId`).
- 11: The reply names what was left out in a sentence of its own, not under "skipped".
- 11: One transaction takes 200 messages, so other messages are handled in between.
  That holds the loop for about 80 ms at a time on an idle machine, and for up to about
  a second on a heavily loaded one. After a crash or a locked store the import starts again and changes nothing
  twice, but the reply then counts the first part as skipped.
- 11: The file name in a reply is cut to one short line but not run through
  `plainLine`, whose invisible characters would change the name the story expects.
- 11: Not built: undoing an import, and a check that the export is of this chat. No
  story asks for either.
- 12: Trust is a head count: the members Telegram counts must equal the bot plus the
  trusted people it confirms one by one. It is checked at each use and never kept.
  Any failure means not trusted, and so do another bot and an anonymous administrator.
- 12: The learner waits until a message is 10 minutes old. That leaves time to edit it,
  and the local model answers the chat first.
- 12: Learning uses the local model for every chat (§6). A chat on a subscription gets
  only entries learned in that same chat, so nothing crosses chats to a provider.
- 12: An entry learned in a private chat is used and shown only there. One learned in a
  group may be used in every trusted chat. Its source then reads "another chat", without
  a `/show` command, which would not find it.
- 12: Each entry has one source message, and the model must quote the words that say it.
  A quotation that is not in the message drops the entry.
- 12: Editing a message hides its entries until it is read again. Forgetting closes the
  message for good, whatever it is changed to.
- 12: Forwarded messages teach nothing: they are somebody else's words. Imported ones
  and documents do not either.
- 12: The limits are 1500 characters for a person and 120 for an entry, held in code. A
  model only names entries that others make superfluous. It never rewrites one, and
  without a usable answer the oldest entries go.
- 12: After three useless answers about one message, that message is passed over. An
  unavailable model never counts as a useless answer.
- 12: Preferences serve questions and talk, not summaries and never a web search. An
  answer from preferences alone counts only if it cites one.
- 12: What the bot already said in a chat stays in that chat's short dialogue. After a
  guest joins, no profile is read, but an earlier reply can still shape the next one.
- 12: `profile_entries` and `profile_readings` are new tables without a new schema
  version, like those for reminders and the brief.
- 13: A report needs `ask` as well as `reports`, because it shows what the chat remembers.
- 13: Two model calls: one reads which form and topic are wanted, one arranges numbered
  notes. The topic must be a quotation from the message, otherwise the whole message is
  searched. When the search finds nothing, the second call is not made.
- 13: The model names notes by number and code turns the numbers into ids. A part without
  a valid number is dropped, and a report without parts is not sent. Code cannot check
  that a note supports what the part says; the quoted sources let a reader do so.
- 13: The model reads at most 8,000 characters, each message whole or not at all, and
  writes at most 8 parts. The reply says how many messages were left out.
- 13: Title, overview, and headings are cut to a fixed number of lines, so the folded
  page always fits two screens. A report and a timeline unfold from the top while there
  is room. An overview always starts folded.
- 13: Slides are a strip that scrolls sideways at a fixed height. Without script there is
  no other way to turn them that also keeps the page short.
- 13: The height is an estimate with widths rather too wide than too narrow. A larger
  font set on the phone can still make the page longer.
- 13: Labels such as "Sources" and the dates are in English, like all fixed texts of the
  bot. What the model writes follows the language of the notes.
- 13: Sources are messages of the chat, or library records in the owner's private chat.
  A report never searches the web, so no web link is among them yet.
- 13: The file is sent before the text and counts as the first part of the reply. After
  a crash between sending and noting it, it may arrive twice, like any reply. When
  Telegram refuses it for good, the bot says so.
- 13: No profile is read for a report.
- 14: Painting is done by `@resvg/resvg-wasm` with DejaVu Sans, pinned as the first
  runtime dependencies; see ADR-0010.
- 14: The model copies the numbers of each point out of the notes it names. Code finds
  them there and adds them up. A point with a number its notes do not hold is left out,
  and the reply says so.
- 14: Code cannot check that a number belongs to its label. The reply therefore lists
  the sources, which an image cannot hold in a usable way.
- 14: One row of 2 to 12 points, as bars or as a line. Bars start at zero, a line where
  its values are.
- 14: A chart is a form of report: it needs `reports` and `ask`, and reads the same notes.
- 14: The image goes out with `sendPhoto`, so that it shows in the chat. Telegram
  compresses it, so letters are three times as large as they are to look.
- 15: The lock is an SQLite file held with an exclusive transaction for the life of the
  process. The system frees it however the process ends, so there is no stale lock and no
  confusion with another program that got the same process id. Node has no file lock.
- 15: The assistant writes its id and the health of its parts to `run/state.json` in the
  data directory, on each change and at least every half minute. `status` reads that
  file, so no port is opened. After two minutes of silence it says "not responding".
- 15: `status` asks the local model service itself, because the assistant may not have
  needed it for hours. Status exits with 1 unless every part is well.
- 15: The first poll, and the first after a failure, does not wait for a message. So
  "connected" means that Telegram has just answered.
- 15: `start` refuses when Ollama or its model is missing; `serve` does not. Voice
  messages and charts are reported by the doctor and never keep the bot from starting.
- 15: `start` leaves a bot running that cannot reach Telegram yet: it keeps trying.
  `start` then says so and exits with 1.
- 15: `stop` sends SIGTERM and waits up to 200 seconds, longer than one model run may
  take. A second `stop` ends the bot at once, with status 0, so that the login
  service does not start it again. Nothing sends SIGKILL.
- 15: The program reads `.local/secrets.env` as data and never runs it. A line that a
  shell would read in another way is refused by its number, never with its text. The
  file wins over the environment, as when it was loaded by hand. The new process gets
  the raw environment and reads the file itself, so secrets are not in it.
- 15: Only the `assistant` and `telegram` commands read the file. The `knowledge`
  commands of Phases 1 to 3 work as before.
- 15: The process tests put Telegram on loopback through an entry script of their own
  (`tests/paios/loopback-cli.ts`). No setting of the program can send the token elsewhere.
- 16: `src/paios/settings.ts` names every variable, and every other file takes the name
  from there. "The code" in the story is `src`: what the tests and the benchmark read are
  not settings of the product.
- 16: The documentation test asks the TypeScript compiler which values are an environment,
  so a read is found under any name and through any function. A search for `process.env`
  would miss nearly all of them. `typescript` was a development dependency already.
- 16: Variables that PAIOS only hands on to the tools of the subscriptions are documented
  too, as not being settings of PAIOS.
- 16: On macOS the definition is a launch agent, on Linux a systemd user unit with the link
  that enables it. `autostart on` writes the files and never talks to launchd or systemd, so
  it takes effect at the next login. It starts nothing.
- 16: The service runs `assistant serve`. It restarts the bot after a failure, a minute
  apart, and not after a stop by the owner. systemd also leaves it off after exit code 2, a
  wrong setting; launchd cannot tell the codes apart and tries each minute.
- 16: The definition holds `PATH` and, if set, `NODE_EXTRA_CA_CERTS`, which Node.js reads
  before any settings file. Everything else comes from `.local/secrets.env`. A setting that
  only the terminal has would be missing at login, so `autostart on` names it and refuses.
- 16: Without `HOME` the command stops. It does not fall back to the home of the account,
  where a test could write by mistake.
- 16: `autostart off` leaves a running bot alone.
- 16: `serve` puts a large log aside by itself when its output is that log. Before, only
  `start` did, and a login does not go through `start`.
- 16: The secrets test makes new random secrets in the real formats each time, runs the
  program with them, and looks for them in what Git would take, in the logs, and in the
  definition. It searches the tracked files of this checkout by the formats, and never
  opens the real settings file.
- 16: The restart test ends the assistant with SIGKILL and then does what a login does: it
  runs exactly what the written definition says, with only what the definition gives.
- 17: The guide has one setup for macOS and Linux with marked variants. The test reads the
  steps, the commands, the settings to fill in, and the expected output from the guide, so
  the two cannot drift apart.
- 17: On the clean machine of the test `brew`, `nvm`, `npm ci`, `curl`, and `ollama` are
  stand-ins that check what they are asked for and bring it from this machine. The lock
  file, the build, and every PAIOS command are real.
- 17: The guide needs Git, Python, nvm, and on macOS Homebrew beforehand. They come with
  their own instructions, and PAIOS does not install them for a person on Linux.
- 17: A forwarded message addressed to the bot is only stored. Somebody else wrote it, so
  following it would let a stranger give orders through the owner. The bot says so.
- 17: A file sent to the bot is tried again for 10 minutes before the sender is told that
  it failed. Before, one lost connection was enough.
- 17: Leaving a chat is queued like any other work. If the bot leaves in the same moment as
  the owner adds it again, the notice of the owner may come too late; add it once more.
- 17: A change of the model clears the short dialogue of the chat. Otherwise words said to
  the local model would go to a provider with the next question.
- 17: Recordings stored while transcription was not set up are transcribed later.

## Round log

### Chunk 17, 2026-12-25

- Done: everything under chunk 17. No tag remains; all 77 scenarios pass.
- Evidence: `npm test` passes 958 of 958. Lint, type checks, story lint, build, Python
  tests, repository validation, and `git diff --check` pass.
- The audit went through the 11 items of the Definition of Done and the Quality Bar. It
  found no stub, no read without a chat scope, and no tool without a `Grant`. It found
  and this round fixed: a failed leave was never tried again; an awaited file was given up
  at once; recordings without a transcription stayed so; failures had no reason in the log.
- The security review of the branch found nothing of high severity. Its five findings are
  fixed, each with a test: forwarded messages were read as commands; reading a chat with
  100,000 messages held up the bot for 14 s (now 1.6 s); a pattern for links took 24 s on a
  hostile text (now 17 ms); the dialogue went along to a new model; and the request
  `GET //` ended the Google sign-in.
- `tests/paios/clean-install.test.ts` adds the guide on Linux, the move to another
  machine with a message and a reminder, and the links of the guide.
- 10 deliberate breaks in a copy are all noticed; the unbroken copy passes.
- Older tests changed: "a failed capture is reported" in `telegram.test.ts` now has the
  file refused for good, because a lost connection is tried again. The test of a failed
  leave in `silent-observer.test.ts` now expects it to be tried again.
- The test of the bounded link pattern was not run against the old pattern; a script
  measured both on the same text.
- Not verified: no real download, Telegram, Ollama, Google, or subscription was used. On
  "Linux" only `uname` said so, on a Mac; no Linux machine and no systemd was at hand.
- Left as debt: TD-016 to TD-019.
- Next: nothing to build. The owner does the live checks above; then the phase review
  closes Phase 9.

### Chunk 16, 2026-12-25

- Done: everything under chunk 16. `./paios assistant autostart on | off`, one file that
  names all settings, and a reference that is checked against the code.
- The 3 scenarios pass without their `@wip` tag. 1 tag remains, for chunk 17.
- Evidence: 941 of 941 tests pass, the files of `npm test` run in two parts: 914 of 914, and all
  27 process tests in their last run. Lint, type checks, story lint, build, Python tests, repository
  validation, and `git diff --check` pass.
- In the full run, 914 of 914 tests passed in one part and 26 of 27 in the other, the
  process tests. The one failure, "the status names an assistant that no longer responds",
  had the Mac asleep for 30 minutes in its middle, so what it had noted was too old. It
  passed twice by itself and in the last run of all process tests.
- 20 deliberate breaks in copies are all noticed; unbroken copies pass. One got through at
  first: a percent sign that systemd would replace. The reader of units in the tests took
  a single sign as it was; it now refuses one.
- Turning the redaction of the log off is noticed by its own test, not by the scenario:
  the Telegram adapter already keeps the address, and so the token, out of its errors.
- Not verified: no definition was loaded by launchd or systemd, and none was written to
  the real home folder. systemd was not at hand; its unit is read by a reader of the tests.
- Older tests changed: `knowledge.test.ts` takes the names of variables from `settings.ts`.
  The made-up token in `delivery.test.ts` is put together from two pieces, because no
  tracked file may hold what looks like a token. What both test is the same.
- For chunk 17: the setup is still in `docs/operations/development-environment.md`; the
  guide has "Start with the machine" and "What PAIOS takes from the terminal". A new
  setting needs a line in `settings.ts`, `.env.example`, and `HOW_TO_USE.md`; the
  documentation scenario fails without them. `.local/` must be ignored in the clean
  checkout, or the program refuses to use it.
- For chunk 17: about 20 minutes of full load with the lid closed send this Mac to sleep
  for 30 minutes ("Dark Wake Thermal Emergency" in `pmset -g log`). Run the process tests
  (`assistant-commands`, `operations`) apart from the rest.

### Chunk 15, 2026-12-25

- Done: everything under chunk 15. `./paios assistant start | stop | status | serve`.
- The 5 scenarios pass without their `@wip` tag. 4 tags remain.
- Evidence: 928 of 928 tests, run with `npm test`'s files three at a time
  (`--test-concurrency=3`); lint, type checks, story lint, build, Python tests,
  repository validation, and `git diff --check` pass.
- Plain `npm test` was not green in this round. Its last run passed 925 of 928 with the
  Mac at 23% of its speed. The three were audio tests of Phase 1, whose program launches
  passed their 10 s limit. They pass when fewer files run at once. The limit was left alone.
- The stories and `tests/paios/assistant-commands.test.ts` run the real program as
  background processes against servers on loopback.
- 13 deliberate breaks in copies of the compiled code are all noticed: 12 fail an
  assertion, and one ("stop" never asks the process) runs into the time limit because
  the stop never ends. Unbroken copies pass. One break got through at first: a failed
  poll noted as a good one. "Not connected" was also printed when nothing had been noted
  yet, so on a slow machine the test proved nothing. It now waits for the note, and a
  test in `telegram.test.ts` covers the loss and return of the connection without timing.
- The process tests run one after another. Side by side, the making of a repository in
  one held up the loopback servers of the other, and commands found the model
  unreachable when the Mac was slow.
- Not verified: no start with the owner's settings, the real Telegram, or Ollama.
- Older test changed: the sign-in test expects `./paios assistant stop` and `start`
  where it expected `telegram serve`, because the command now names those.
- Older test changed: "telegram doctor reports ready" now has the `.gitignore` of the
  real repository in its fixture, because the doctor also checks the data directory.
- Each program launch costs about 0.15 s on this Mac, one after another, because the
  system checks it. That is why the process tests are slow and gain little from running
  side by side.
- For the next round: with the lid closed this Mac sleeps in the middle of a run, also
  under `caffeinate`, and at times is held at 23% of its speed. Waits by the clock then run
  out. `pmset -g therm` and `pmset -g log` tell. Run a failed test again by itself before
  judging it, and look for the reason either way.
- For chunk 16: the login service should run `assistant serve`, not `start`: it must stay
  in the foreground, and Ollama may come up later than the bot. `serve` needs `git` and
  the tools of the subscriptions on its `PATH`. A stop by the owner exits with 0, so the
  service must restart it only after a failure. `assistant-process/settings-loader.ts`
  reads the file, and `cli-context.ts` holds what a command gets.
- For chunk 17: `HOW_TO_USE.md` now names the commands under "Use the Telegram
  Assistant"; the setup is still in `docs/operations/development-environment.md`.

### Chunk 14, 2026-12-25

- Done: everything under chunk 14. Asked for a chart, the bot sends a PNG drawn from
  numbers in the memory of that chat.
- The scenario passes without its tag. 9 tags remain.
- Evidence: 911 of 911 tests with `npm test`; lint, type checks, story lint, build,
  Python tests, repository validation, and `git diff --check` pass.
- The tests decode the PNG and measure its bars with a reader of their own
  (`tests/paios/png.ts`); the story runs the real painter.
- Rendered six samples and looked at them: English and Ukrainian, bars and lines,
  negative values, twelve months, and long labels.
- 12 deliberate breaks in copies of the compiled code all turn tests red, among them
  unchecked numbers, no escaping, and a font without Cyrillic; an unbroken copy passes.
  Bars that did not start at zero got through at first; a test for that was added.
- Not verified: no real model read a chart request, and no image went through Telegram.
- `StoredReply` and `sendFile` now take a `TextFile` or an `ImageFile`. Images are stored
  as base64, because a reply waits on the disk as JSON.
- For chunk 15: a start check could paint a small image; a missing package shows only
  when the first chart is asked for. After an update, `npm ci` has to run.
- For chunk 17: a clean install now needs the two runtime packages.

### Chunk 13, 2026-12-25

- Done: everything under chunk 13. The bot makes an overview, a timeline, slides, or a
  plain report from the memory of one chat and sends it as one HTML file.
- The 6 scenarios pass without their `@wip` tag. 10 tags remain.
- Evidence: 855 of 855 tests, run as four processes side by side and `knowledge.test.ts`
  alone after them, with the files that `npm test` runs; lint, type checks, story lint,
  build, Python tests, repository validation, and `git diff --check` pass.
- `MessagingProvider` gained `sendFile`. The contract covers it, and the Telegram adapter
  passes it against scripted HTTP.
- The tests read the page with a strict reader and a layout of their own
  (`tests/paios/report-page.ts`), not with the numbers of the renderer.
- Rendered generated samples in headless Chrome, 390 pixels wide: a Ukrainian overview,
  timeline, and slides, and English slides. The policy let the style sheet through, and
  each page was shorter than two screens.
- 10 deliberate breaks in copies of the compiled code all turn tests red, among them no
  escaping, no policy, unchecked note numbers, and no check of `ask`; an unbroken copy
  passes.
- Not verified: no real model wrote a report, and no file was opened inside Telegram.
- Older tests changed: `requests.test.ts` no longer expects "not available yet", because
  no such tool is left. TD-011 is resolved and `notAvailable` is deleted. Fake fetches
  read text bodies through `textBody`, since a body can now be a form.
- For chunk 14: `OutboundFile` carries text only. A PNG needs bytes in `messaging.ts`
  and in the stored reply. `makeReport` is the place where a chart request would branch.

### Chunk 12, 2026-12-24

- Done: everything under chunk 12. The bot learns preferences of the trusted people,
  uses them where everyone is trusted, shows a person their own, and forgets on request.
- The 8 scenarios pass without their `@wip` tag. 16 tags remain.
- Evidence: 817 of 817 tests, run as four processes side by side and `knowledge.test.ts`
  alone after them, with the files that `npm test` runs; lint, type checks, story lint,
  build, Python tests, repository validation, and `git diff --check` pass.
- `MessagingProvider` gained `memberCount` and `isMember`. The contract covers them, and
  the Telegram adapter passes it against scripted HTTP.
- 5 deliberate breaks in copies of the compiled code all turn tests red: no head count,
  the chat's model instead of the local one, learning from forwarded messages, no size
  limit, and learning from a guest.
- Not verified: no real model has learned a preference, and no real group was counted.
- Older tests changed: the locked-store test in `nothing-lost.test.ts` expects one more
  log line, `profile waiting`. `main-model.test.ts` and the story world set their clocks
  close to their messages, so that the learner does not call the model in between.
- Fixed: the first clause of the chat memory contract, from chunk 11, failed about one
  run in eight. It took the first of four equally good hits, whose order is random. It
  now checks all four.
- Known, not fixed: `audio diagnostics validate configured executables and model without
  exposing paths` in `knowledge.test.ts` failed in both runs beside the other processes
  and passes alone. The diagnostics give a program 5 s to start. During the last run the
  first start of a new script took up to 4.4 s, so the limit is the likely cause.
- For chunk 13: preferences reach a prompt only through `readPreferences` in
  `profiles/trust.ts`. A report that wants them must go through it as well.
- For chunk 15: `assistant.schedulers` holds three loops. The new log event is
  `profile`, with the outcomes `waiting` and `skipped`.

### Chunk 11, 2026-12-24

- Done: everything under chunk 11. The owner attaches a Telegram Desktop export and
  the bot takes it into the memory of that chat only.
- The 6 scenarios pass without their `@wip` tag. 24 tags remain.
- Evidence: 777 of 777 tests, run as four processes side by side with the files that
  `npm test` runs; lint, type checks, story lint, Python tests, repository validation,
  and `git diff --check` pass.
- 20,000 generated messages took 7.9 s with the test file alone. 99 live messages were
  captured meanwhile, the slowest in 87 ms. Under the full parallel test run it was
  21.6 s, 100 messages, and 911 ms. Most of the time is SQLite inserting and indexing.
- `ChatMemory` gained `importMessages`. Its checks are inside the four existing clauses
  of the contract, because the model switching story fixes their number.
- 15 deliberate breaks in copies of the compiled code all turn tests red; an unbroken
  copy passes.
- Not verified: no file written by a real Telegram Desktop was read, and nothing was
  sent through Telegram.
- Older tests changed: `requests.test.ts` expects "not available yet" only for reports,
  and for an import without a file the explanation how to attach one. Two hand-made
  stores in `chat-memory.test.ts` pass the new method on.
- For chunk 13: `notAvailable` answers only for reports now (TD-011).

### Chunk 10, 2026-12-24

- Done: everything under chunk 10. The owner gets one brief each morning in the
  private chat, can change its time, and can ask for unread email.
- The 6 scenarios pass without their `@wip` tag. 30 tags remain.
- Evidence: 760 of 760 tests, run as four processes side by side with the files
  that `npm test` runs, and `nothing-lost.test.ts` split by test name; lint, type
  checks, story lint, Python tests, repository validation, and `git diff --check`
  pass.
- `EmailProvider` has the fake `FakeEmail` and the contract in `email-contract.ts`,
  which `createGmail` passes against scripted HTTP. `CalendarProvider` gained `on`,
  the events of one day, and its contract covers it.
- 29 deliberate breaks in copies of the compiled code all turn tests red. At first
  four did not: event titles that were not cleaned, a hidden store failure, and two
  missing grant checks. Seven tests were added for them.
- Not verified: no real call to Google, no real model has picked plans, and no brief
  was sent through Telegram.
- Older tests changed: `requests.test.ts` lists only reports and import as not
  available; `google-login.test.ts` expects both rights; the locked-store test in
  `nothing-lost.test.ts` expects one more log line, `brief waiting`.
- For chunk 13: `notAvailable` still answers for reports and import (TD-011).
- For chunk 15: `assistant.schedulers` holds the two loops, for reminders and the
  brief. The log events are `brief`, `brief calendar`, `brief email`, and `brief plans`.
- For any chunk that shows text by strangers: `plainLine` in `actions/web-links.ts`.

### Chunk 0, 2026-12-24

- Wrote ADR-0009 and this plan. No code changed.
- Baseline before the change: lint, type checks, story lint, repository
  validation, and Python tests pass; `npm test` 267 of 267, of which 77 are
  placeholders that pass because they fail as marked.
- For the next round: read ADR-0009 §1, §2, and §13 first. The unscoped reads
  are in `telegram/ask.ts` (`answerQuestion`, `summarizeRecords`) and
  `telegram/assistant.ts` (`/show` and both buttons). The world cannot import
  the fakes in `telegram.test.ts`, because importing a test file runs its
  tests; move them first.
- Existing tests seed records without a chat and expect answers from them in
  chat 100. They stay valid when chat 100 is the owner's private chat
  (owner library, §1). Change their setup, not their assertions.

### Chunk 1, 2026-12-24

- Done: schema version 5 with migration, `ChatScope` and `ChatMemory`, scoped
  reads in every Telegram path, Ukrainian search words, the owner id setting,
  the memory contract, and the first part of the story world.
- Both scenarios pass without their `@wip` tag. 75 tags remain.
- Evidence: `npm test` 291 of 291; lint, type checks, story lint, Python
  tests, repository validation, and `git diff --check` pass. Five deliberate
  breaks in a copy of the compiled code each turned tests red: no chat filter,
  owner library open to all, content deduplication in chats, and migration
  without each of its two pragmas.
- The chat-memory tests first failed at compile time, because the module did
  not exist, not on their assertions. The five breaks above cover that gap.
- The Phase 2 test for duplicate text changed its setup, not its assertions:
  it now delivers the same message twice, because two messages with the same
  text are two memories (ADR-0009 §1).
- `knowledge/backup.ts` needed no change. It copies files only for the types
  that have one, so messages are covered by the database snapshot.
- No real store was opened and no live service was called.
- For chunk 2: once messages are saved as `message`, "recent notes" in
  `telegram/intent.ts` must include that type; it asks for `note` only.
  Neighbors and time ranges on `ChatMemory` belong to chunk 3. The `workspace`
  filter of `listRecords` is now used only by tests. New chat-facing code must
  read through `ChatMemory`; the import ban test fails otherwise.

### Chunk 2, 2026-12-24

- Done: everything under chunk 2. The bot stores all talk in active chats,
  replies only to a ping, and leaves chats the owner did not add it to.
- All 11 scenarios pass without their `@wip` tag. 64 tags remain.
- Evidence: `npm test` 339 of 339; lint, type checks, story lint, Python
  tests, repository validation, and `git diff --check` pass. Ten deliberate
  breaks in a copy of the compiled code each turned tests red, among them a
  reply without a ping, a stranger activating a chat, an edit crossing chats,
  and a batch of dropped updates that keeps the cursor.
- The new tests first failed because `chat-registry.ts` and the new fields did
  not exist, not on their assertions. The breaks above cover that gap.
- Phase 2 and chunk 1 tests changed in setup and types only.
- No live service was called, and the bot was not started.
- For chunk 3: `recentRecords` in `telegram/ask.ts` is the one place that lists
  records for a person. `ChatRecord.message` has the author's name and the time
  for the sources. `AssistantWorld` in `tests/assistant/world/` drives the real
  adapter against `FakeTelegram`; its fake model always says "an answer", so
  chunk 3 must make it scriptable.
- For chunk 4: `parseIntent` decides question or statement by form and must be
  replaced (TD-009). `listensTo` in `telegram/assistant.ts` is where the
  sender is first compared with the owner.
- For chunk 5: a message that nobody addressed to the bot and that could not be
  stored is logged as `error` or `failed` and then acknowledged, so it is lost.
  The spool must close this gap.

### Chunk 3, 2026-12-24

- Done: everything under chunk 3. Answers read the messages around each hit and
  list their sources; a chat can be summarized for a day or a week.
- All 4 scenarios pass without their `@wip` tag. 60 tags remain.
- Evidence: `npm test` 366 of 366; lint, type checks, story lint, Python tests,
  repository validation, and `git diff --check` pass.
- The 4 scenarios failed on their own assertions before the code existed. The
  new unit tests were written before most of the code but first failed at
  compile time, so 18 deliberate breaks were tried in copies of the repository.
  16 turned tests red. The other two removed the chat filter from `neighbours`
  and from `between`:
  - `neighbours`: nothing leaked, because every record is read again within the
    scope, but messages of other chats could take the places of real
    neighbours. The memory contract now covers this, and the break turns it red.
  - `between`: no visible effect, because it has no limit and the second scoped
    read drops foreign records. The filter stays as the first of two barriers.
- No live service was called, and the bot was not started.
- For chunk 4: `ukrainianSummary` and `findPeriod` in `telegram/` recognize a
  period by its wording, like the rest of `parseIntent`; the interpreter should
  return a `Period`. "What did I capture today" still lists the newest records
  of any day.
- For chunk 5: when replies are split, remove the cut in `withSources`.
- For chunk 6: `maxReadCharacters` in `telegram/ask.ts` is chosen for the
  local context window. `RetrievedRecord` now has `author` and `sentOn`.
- For chunk 7: `src/paios/time-zone.ts` gives the local date of an instant and
  the start of a local day. Turning a local time of day into an instant is
  still missing.
- If the model answers that it cannot find something although the search had
  hits, the reply still lists those hits.

### Chunk 4, 2026-12-24

- Done: everything under chunk 4. People are known by user id, every tool
  needs a grant, and the local model reads what a message asks for.
- All 6 scenarios pass without their `@wip` tag. 54 tags remain. *Lets the
  owner widen a person's preset* belongs to chunk 8.
- Evidence: `npm test` 415 of 415; lint, type checks, story lint, Python tests,
  repository validation, and `git diff --check` pass.
- The new tests ran before the implementation existed: 40 failed. Then 14
  deliberate breaks were tried in copies of the repository. 13 turned tests
  red. The other removed the grant check inside the memory tools, which only
  the compiler covered; a test was added, and the break now turns it red.
- One new test was wrong and was corrected: it expected the same words in two
  messages to be one record. They are two records since chunk 1. A test for a
  message delivered twice was added.
- No live service was called, and the bot was not started. Whether the local
  model reads requests well, above all in Ukrainian, is not known.
- For chunk 5: a crash between storing and reading leaves the guessed role. A
  message delivered again is read again and corrected. A failed reading is
  acknowledged and not repeated (TD-009).
- For chunk 6: a new provider must implement `structure` and pass
  `tests/paios/structured-output-contract.ts`.
- For chunks 7 to 13: a tool takes a `Grant` and calls `Grant.require`, as in
  `telegram/memory-tools.ts`. Replace `notAvailable` in `telegram/assistant.ts`
  tool by tool (TD-011).
- For chunk 8: `People.named` finds a person by alias, and `People.change`
  stores a change with its author. Reading the person and the capabilities from
  a message is still missing.
- Questions asked by voice are still stored and not answered.

### Chunk 5, 2026-12-24

- Done: everything under chunk 5. A message is stored or spooled before it is
  acknowledged; answers follow from a table, one lane per chat; transcription
  runs in a worker thread; `serve` stops on a signal and logs JSON lines.
- The scenario passes without its tag. 53 tags remain.
- Evidence: `npm test` 470 of 470; lint, type checks, story lint, Python tests,
  repository validation, and `git diff --check` pass.
- Two tests end the assistant in a process of its own right before every single
  write and send: one on the normal path, one while the spool is emptied. After
  the restart each message is there once and each request is answered.
- 14 deliberate breaks were tried in copies of the compiled code. 13 turned
  tests red. The other, which took a message out of the spool before storing it,
  showed that no test crashed while the spool was emptied. The second crash test
  was added, and the break now turns it red.
- Two bugs were found and fixed on the way: a stop
  marked the recording in progress as failed, and `paios` reported every
  failure as a missing Git repository.
- Two older tests changed. The one for a very long answer checked that it is
  cut; it now checks that all of it arrives, in parts that Telegram accepts.
  The other only passes the transcription in its new form.
- No live service was called, and the bot was not started.
- For chunk 6: a model call runs in the lane of its chat, so a slow one delays
  only that chat. An error of the model provider is answered at once and not
  repeated by the lane.
- For chunk 7: use `withRetry` and `isRetryable` in `telegram/retry.ts` for
  reminders. The lanes send only what is a row in `assistant_requests`.
- For chunk 8: a request may run again after a crash, so an event needs an id
  derived from its message (ADR-0009 §3).
- For chunks 15 and 16: `stop-signal.ts` turns SIGINT and SIGTERM into an abort
  signal. `spooledCount` and `Spool.asideCount` are there for the health check.
  The log goes to standard output and is not kept in a file yet.
- `npm test` takes about a minute. The operations story and the two crash tests
  need 15 to 25 seconds each: every opening of a locked store waits 5 seconds,
  and every crash is a process of its own.

### Chunk 6, 2026-12-24

- Done: everything under chunk 6. The owner's private chat can use the local
  model, the Claude Code subscription, or the Codex subscription; other chats
  stay local until the owner sends `/model` there.
- All 8 scenarios pass without their `@wip` tag. 45 tags remain.
- Evidence: `npm test` 554 of 554; lint, type checks, story lint, Python tests,
  repository validation, and `git diff --check` pass.
- `npm run test:model-integration` is new and not part of `npm test`. It runs
  both adapters with the installed Claude Code 2.1.358 and Codex 0.146.0
  against a server on this machine that plays the vendor: 5 of 5. It shows that
  neither program opens a file or skill named in a message, that Claude Code
  offers no tool, that `gpt-5.6-sol` is refused, and that both limits arrive
  with their reset time.
- Not verified: no real model service was called and no real sign-in was used.
  Whether either subscription, or Ollama, gives a usable answer is not known.
- The tests of the settings, `/model`, and the failure texts were written
  before the code but first run after it, and the 8 scenarios were bound after
  it. All of them passed at the first run, so none was seen failing. 18
  deliberate breaks in copies of the compiled code each turned tests red, and
  the unbroken copy stayed green.
- One older test changed. `telegram serve logs JSON lines` let the model answer
  with nothing and expected `handled`; that is now an `error`, so its model
  gives a real answer. Its assertions are the same.
- For chunk 9: `Models` in `synthesis/select.ts` holds one provider per name, and
  `modelOf` in `telegram/assistant.ts` picks the one of a chat. Neither
  subscription gets its own web search; both run without tools.
- For chunks 10, 12, and 13: a new operation goes into `synthesis/operations.ts`
  and then works with all three. Profile learning takes `providers.local`
  directly (ADR-0009 §6). Work without a chat needs a rule for its model.
- For chunk 15: the doctor shows the main model but does not check a sign-in.
- For tests: `tests/paios/model-fakes.ts` has the scripted programs, and the test
  world has `mainModelIs`, `limitIsReached`, and the observation `asking`.

### Chunk 7, 2026-12-24

- Done: everything under chunk 7. A permitted person sets, lists, and cancels
  reminders of the chat they write in, and the assistant delivers them there,
  late ones included.
- All 3 scenarios pass without their `@wip` tag. 42 tags remain.
- Evidence: `npm test` 605 of 605; lint, type checks, story lint, Python tests,
  repository validation, and `git diff --check` pass.
- A round that sets and delivers a reminder was ended before each of its steps
  that reach the disk or the chat. After the next start there was one reminder,
  delivered, with at most one message repeated.
- 13 deliberate breaks in copies of the compiled code each turned tests red or
  made them hang (the timer that is never ended); the unbroken copy stayed green.
- Not verified: no real model has read a reminder. Whether the local model fills
  the optional fields of the form well, in either language, is not known.
- One older test changed. The test of the locked store in
  `nothing-lost.test.ts` now also expects the line `reminders waiting` in the
  log. `reminders` left the list of tools that are not built.
- For chunk 8: `resolveWhen` in `actions/when.ts` turns the parts a model read
  into a time or a question; spread `whenFields` into the form and
  `whenInstructions` into the instructions. `readForm` in
  `telegram/requests.ts` runs the model and checks the result. In
  `telegram/assistant.ts`, `runReminders` shows how a tool gets its grant and
  how a failed reading is told.
- For chunks 10, 12, and 15: `createScheduler` in `scheduler/scheduler.ts` only
  knows reminders. A daily job needs its own table and a second step in `tick`.
  `runAssistantOnce` ticks once at its end; `runAssistant` has a timer.
- For tests: `FakeClock` is in `tests/paios/clock-contract.ts`. The test world
  has `timeIs`, `stopsAt`, `startsAt`, and `modelReads(request, form)`. It lets
  the bot speak unasked only to deliver a reminder that was due.

### Chunk 8, 2026-12-24

- Done: everything under chunk 8. `./paios assistant google-login` connects the
  owner's Google calendar, a permitted person adds events by message, and the
  owner changes what a person may do by message.
- All 4 scenarios pass without their `@wip` tag. 38 tags remain.
- Evidence: `npm test` 666 of 666; lint, type checks, story lint, Python tests,
  repository validation, and `git diff --check` pass.
- 18 deliberate breaks in copies of the compiled code: 16 turned tests red at
  once. Two in `actions/permissions.ts` did not: its grant check, which
  `People.change` repeats, and the reply about managing permissions. Tests were
  added, and both now turn red. The unbroken copy is green.
- Fixed in finished code: a reminder for a vague day with a time, such as "next
  month at 18:00", was set for today. It now leads to a question.
- Not verified: Google was never called. The sign-in, the adapter, and the error
  reasons follow its documentation and run against a fake written from it. The
  documentation does not say what reading a deleted event returns; the code
  expects the status `cancelled`. That the Calendar API must be enabled by hand
  was not looked up. No real model has read a calendar request.
- The `serve` test with the Google settings was written after the code and passed
  at its first run.
- Older tests changed: `requests.test.ts` no longer lists calendar and
  permissions as tools that are not available.
- For chunk 10: reuse `createGoogleAuth`, `callGoogle`, and `bodyOf` in
  `google/auth.ts`, and `ConnectorError`. Add the Gmail scope to the sign-in,
  where the granted scope is checked, and tell the owner to sign in again. A
  password change ends a token with Gmail scopes. The brief reads events, which
  `CalendarProvider` cannot do yet; look up whether the present scope is enough.
- For chunks 9 to 13: `runCalendar` in `telegram/assistant.ts` shows a tool with
  an outside service, retries, and a failure for the log.
- For tests: `FakeGoogle` in `tests/paios/fake-google.ts` is the network side,
  `FakeCalendar` and `calendarContract` in `calendar-contract.ts` the interface.

### Chunk 9, 2026-12-24

- Done: everything under chunk 9. A permitted person asks for a web search in
  their own words, and the reply keeps the chat's sources apart from the pages.
- Both scenarios pass without their `@wip` tag. 36 tags remain.
- Evidence: 708 of 708 tests (620 in `tests/paios`, 88 in `tests/assistant`), run
  as two processes at the same time with the files that `npm test` runs; lint, type
  checks, story lint, Python tests, repository validation, and `git diff --check`
  pass.
- `model-tools.integration.js`: 6 of 6 with the installed programs. In the new case
  Claude Code 2.1.358 searches against a server of the test and reports the page.
- 18 deliberate breaks in copies of the compiled code all turn tests red. One, which
  puts memory into the query, seemed to survive; the break itself had no effect.
  Corrected, it is caught.
- Not verified: no real search was made and no real model has read findings. How
  Telegram treats the invisible character is not confirmed. The shape of the
  search result comes from the installed Claude Code; an update can change it, and
  then the search is refused, not guessed.
- Older tests changed: `requests.test.ts` no longer lists web search as a tool that
  is not available. Tests that open the Claude adapter now pass it a runner.
- For chunks 10 to 13: `createClaudeCode` in `synthesis/claude-code.ts` is the only
  way to start Claude Code; pass the shared one. `findRecords` in `telegram/ask.ts`
  gives the records for a question. `withPageMarks` in `actions/web-links.ts` cleans
  text by strangers, which suits email as well.
- For tests: `FakeWebSearch` and `webSearchContract` in `web-search-contract.ts`,
  `scriptedClaudeSearch` in `model-fakes.ts`, and `webHolds` in the story world.
