# ADR-0009: Phase 9 Family Assistant Architecture

Status: Accepted
Date: 2026-12-24

The owner delegated architecture and plan decisions for this phase to the
unattended build (`docs/requirements/telegram-assistant-goal.md`, "Build
Method").

## Context

Phase 9 turns the single-user Telegram assistant of Phases 2 and 3 into one
that sits silently in shared chats, keeps each chat sealed, and acts for
people with different permissions. Reading the code on 2026-12-24 showed:

- **Chats are not sealed.** Only `listRecords`, as called for recall, filters
  by chat. `searchRecords` and `getRecord` take no chat, so `/ask`, `/show`,
  `/summarize`, and the inline buttons reach every record (TD-005).
- **Deduplication crosses chats.** Capture deduplicates by content checksum
  over the whole store. The same sentence in a second chat is not stored
  there, and the reply reveals the first chat's record id. A chat history
  also cannot hold "ok" twice.
- **Author and time are lost.** `InboundMessage` has a sender id and a sent
  time; capture stores neither.
- **Every message gets a reply**, and the Telegram adapter does not parse
  mentions, replies, chat type, sender names, membership changes, or captions
  on files.
- **Search ignores Cyrillic.** `toSearchQuery` keeps only `[a-z0-9]`, so a
  Ukrainian question finds nothing.
- **Unlisted updates are refetched.** The adapter drops them without moving
  the cursor.
- **The loop is fragile.** A failed poll or send ends the process, a handler
  error is acknowledged although nothing was stored, and transcription blocks
  the event loop.

ADRs 0002, 0003, and 0005 to 0008 still bind, except where this ADR says it
changes them.

## Decision

### 1. One store, sealed by a required scope

Chat memory stays in `knowledge.sqlite`, behind `src/paios/knowledge/`.

- Schema version 5 adds the record type `message`, whose text lives in the
  database with no managed source file. Imports can bring tens of thousands
  of messages; one file each would make capture and backup slow. Voice and
  documents keep their managed files (ADR-0003).
- A table `message_sources`, one row per record that came from a chat, holds
  the workspace (channel, chat id, thread id), message id, author id and
  display name, sent time, origin (`live` or `import`), and role
  (`statement` or `request`). It is unique on workspace, origin, and message
  id. This supersedes the "no new storage columns" rule of ADR-0008.
- Chat records are deduplicated by message identity within their workspace.
  Records without a chat (CLI, inbox) keep the checksum rule among
  themselves.
- `src/paios/knowledge/chat-memory.ts` exposes a `ChatMemory` interface:
  save, search, get, list by time, neighbours. Every method takes a
  `ChatScope`. A scope can be made only from a workspace, and a missing or
  empty chat id throws `MissingChatIdentityError` before the database opens.
  The filter is part of the SQL.
- Code under `src/paios/telegram/` and the new modules may read chat content
  only through `ChatMemory`. A test fails if one of them imports
  `searchRecords`, `listRecords`, or `getRecord`. The unscoped functions
  remain for the owner's terminal commands.
- The seal is the exact workspace. A forum topic does not see another topic
  or the general thread.
- **Owner library.** Records that belong to no chat (CLI notes, inbox,
  indexed files) are visible in the owner's private chat only. Phase 2
  answered from them there, and they are no other chat's memory.
- When Telegram upgrades a group to a supergroup, the chat id changes. The
  migration notice moves the workspace to the new id in one transaction.

### 2. Retrieval

Retrieval stays lexical (ADR-0002). Two changes make it work for chats:

- Tokens are Unicode letters and digits.
- Each hit brings its nearest messages from the same scope as context,
  because the message that answers a question often shares no word with it.
  "Memories found" counts hits, not neighbours.

Messages with the role `request` are stored but not retrieved, so an earlier
question does not outrank its answer. The message being answered is always
excluded. The bot's own replies are not stored as memory, so it never cites
itself. Citations carry author, date, and chat, oldest first.

### 3. Capture first, then work

Each update is handled in this order:

1. The adapter normalizes it, including chat type, sender name, mention or
   reply to the bot, caption, and membership change.
2. The chat registry decides whether the bot listens in this chat. If not,
   nothing is stored.
3. The speaker is resolved by user id.
4. The message is stored. No model is called.
5. If the message is a ping, a row in `assistant_requests` is written.
6. The update is acknowledged.
7. Request workers answer, one at a time per chat, so a slow model never
   delays capture.

Steps 4 and 5 are two writes, not one transaction (amended in chunk 5). Both
can be repeated without effect and both come before step 6, so a crash between
them makes Telegram deliver the message again, and the missing row is written
then. One transaction would guarantee no more, and would have to carry a
database handle through `ChatMemory`.

Storage failure sends the message to a spool: one fsynced file per message
under `<data root>/telegram/spool/`, drained in order. Nothing overtakes a
spool that is not empty. The update is acknowledged once it is stored or
spooled. This refines the acknowledge-after-commit rule of ADR-0005.

Whether the bot listens in a chat is written in the store. While the store is
away, step 2 cannot be decided, so a message from any chat may wait in the
spool. It is dropped when the spool is drained if the bot does not listen there.

A request survives a crash and may run again, so tools must be idempotent:
the calendar event id and the reminder key derive from the source message.

Only a mention, a reply to the bot, a command addressed to it, or a message
in a private chat is a ping. Everything else gets no reply, including on
failure, which is logged.

A forwarded message is stored and never acted on, whoever forwards it (amended in
chunk 17). Leaving a chat is queued work as well, so it is tried again after a lost
connection and skipped if the owner has added the bot since.

### 4. Chats, people, and permissions

- `TELEGRAM_OWNER_ID` names the super admin. `TELEGRAM_TRUSTED_PEOPLE` lists
  the other trusted people as `alias:user_id`, for example `wife:222`.
- The `chats` table lists active chats. The owner adding the bot activates a
  chat. Anyone else adding it makes the bot leave and store nothing. If the
  join notice was missed, the owner's own ping activates the chat; other
  messages there are dropped. `TELEGRAM_ALLOWED_CHAT_IDS` stays as an
  optional seed list.
- Capabilities are a closed set: ask, web search, calendar, reminders,
  reports, email, import, manage permissions. The owner has all of them,
  derived from configuration and not editable. Everyone else starts with
  ask, web search, and reports. Permissions are per person, stored in
  `person_permissions`; changes go to `permission_changes` with their author.
- `authorize(person, capability)` returns a `Grant` or a refusal. Tools
  demand a `Grant` in their signature, so an unchecked call does not compile.
- The owner names a person by alias, reply, or mention. A display name is
  never accepted, because anyone can copy one.
- Calendar details and email reach only a private chat; in a shared chat the
  bot confirms the event it just created and nothing else from the calendar.

### 5. Understanding a request

Slash commands and the existing patterns in `intent.ts` are tried first and
need no model. Other pings go to a `RequestInterpreter`, which asks the
chat's model for one item of a closed, schema-checked set of request types.
Model output is untrusted:

- code validates it, then checks permission, then runs the tool;
- the model cannot name a chat, a user id, or a permission grant to itself;
- dates come back as parts with the words they were read from. Those words
  must occur in the message, and code resolves the parts against the clock
  and time zone. A missing part leads to a question, never a guess.

This supersedes the "no state-changing command" rule of ADR-0007. Its
grounding rule stays and applies to every provider.

### 6. Models

`AnswerSynthesisProvider` remains the boundary, with a structured-output
operation added for interpretation, profiles, plans, and reports.
`PAIOS_MAIN_MODEL` selects `local` (default), `claude-subscription`, or
`codex-subscription`. ADR-0006 requires a disclosed decision for a non-local
adapter; this is that decision.

- The setting applies to the owner's private chat. Every other chat uses the
  local model until the owner selects a cloud model for it.
- There is no fallback from local to cloud. If the local model is down, the
  bot says so.
- Adapters run the vendor's command-line tool headless, with the prompt on
  standard input, an empty working directory, and an environment stripped of
  PAIOS and Telegram variables.
- Built-in tools, MCP servers, user settings, and session files are off. For
  Claude Code these are `--tools ""`, `--strict-mcp-config`,
  `--setting-sources`, and `--no-session-persistence`. For Codex they are
  `--disable shell_tool`, `--ephemeral`, and `--ignore-user-config`; a
  read-only sandbox alone is not enough, because it can still read files.
- The flags do not turn off every tool of Codex. Before a version of Codex is
  used, its request is caught on this machine and read. With any tool beyond
  `update_plan` and `request_user_input`, Codex is not used.
- Both programs replace a name after `@` or `$` with the content of a file or
  skill. The prompt is JSON with these two characters escaped.
- API keys are not passed on, because they would be billed instead of the
  subscription. The Claude adapter stops at 90 % of a usage window, and until a
  restart once paid credits were used.
- Only the exact command `/model` changes the model of a chat, and only the
  owner may send it. A model's reading of a message never does.
- Profile learning always uses the local model.

### 7. Scheduler

`src/paios/scheduler/` runs on its own timer inside the assistant process and
reads time from a `Clock` interface. Its work is a pure `tick(now)` over rows
in `knowledge.sqlite`. One process keeps the single-writer rule of ADR-0002.

- Times are stored in UTC with the zone they were given in
  (`PAIOS_TIME_ZONE`, default the system zone).
- Delivery is at least once: send, then mark delivered. A crash between the
  two can repeat a reminder, which is better than losing it.
- A reminder delivered late says when it was due. A missed brief is sent once
  if the system starts later the same day.
- Transcription moves to a worker thread, so it cannot delay the timer.

### 8. Actions and connectors

Each capability has an interface, a fake, and a shared contract test.

| Interface | Real adapter |
| --- | --- |
| `CalendarProvider` | Google Calendar REST over `fetch` |
| `EmailProvider` | Gmail REST over `fetch`, read-only |
| `WebSearchProvider` | Claude Code, headless, web search tool only |
| `Clock` | System clock |

- The owner signs in to Google once from the terminal. The refresh token goes
  to `.local/secrets.env`.
- Web search is off until `PAIOS_WEB_SEARCH` names a tool. The search receives
  only the words of the person asking, never text taken from memory, whatever
  model serves the chat (amended after review: a chat with a cloud model was
  once allowed to enrich the query from its own memory).
- Links come from the tool's search results, never from the model's text.
- Codex is not an adapter for web search: the JSON output of version 0.146.0
  does not hold the addresses of the pages found, so the rule above cannot be
  met.
- The search returns its findings to the chat's own model, which has no web search.
  Both the findings and the page titles are untrusted text, and code removes
  every link that the search did not return.

### 9. Profiles

Profiles live in a `profile_entries` table with the source record of each
entry, for the owner and the configured trusted people only. A background
task distills new messages after they are stored.

- A chat is trusted when Telegram's member count equals the bot plus the
  trusted people confirmed present. The check runs at each use and fails
  closed. Bots cannot list members, and a count cannot miss a silent guest.
- An entry learned in a private chat is used in that chat only. Otherwise a
  note about a surprise gift could surface in the family chat. Entries from
  shared chats are used in any trusted chat on the local model. A chat with a
  cloud model gets only the entries learned in that same chat, so nothing from
  another chat goes to a provider (amended in chunk 12).
- The size limit is enforced by code after the model condenses.

### 10. Reports

The model returns a typed `ReportSpec`: form, title, content, and source ids.
Code checks the ids against what was retrieved and renders fixed templates.
The model never writes HTML or script. Files are self-contained, and a
content security policy blocks every network load. Charts are drawn as SVG
and sent as PNG. Node cannot rasterize SVG, so the chart chunk chooses a
pinned rasterizer and records it in its own ADR (ADR-0010).

### 11. Import

A Telegram Desktop `result.json` attached to a chat is imported on the
owner's request, in one transaction per batch, with origin `import`. Message
ids in an export match live ids only in supergroups, so import also skips a
message whose author, time, and text match a stored one.

### 12. Operations

`./paios assistant start | stop | status | serve | autostart on | autostart off`
runs the system.
`./paios status` keeps its present meaning.

- `start` loads `.local/secrets.env`, checks the environment, refuses to
  start on a failure, takes a single-instance lock, and waits until the
  process reports ready.
- A login service restarts it: launchd on macOS, a systemd user unit on
  Linux. The owner enables it; the build does not.
- All settings are declared in `src/paios/settings.ts`. Logs carry ids and
  outcomes, never message text, and pass through a redactor.

### 13. How stories are bound

`tests/assistant/world/` holds one `AssistantWorld` that drives the real
modules. Only the boundaries are fake:

| Boundary | Fake |
| --- | --- |
| Telegram | A stateful Bot API behind `FetchLike`, so the real adapter runs |
| Models | Scripted provider that records each request |
| Transcription | The existing `runProcess` seam, as in `telegram.test.ts` |
| Calendar, email, web, clock | The fakes that pass the contract tests |

- The store is a real SQLite file in a temporary folder. A restart closes
  every component and opens the same folder.
- `ChatMemory` is wrapped by a recorder that notes the scope of each call and
  the workspace of each record returned. "No other chat's memory is searched"
  is told from both.
- "No request leaves this machine" counts every fetch and subprocess that is
  not loopback or the Telegram Bot API.
- The world notes every outcome line from recorded calls, stored rows, or
  sent messages, never from the feature text.
- Stories list different amounts of detail, so a binding chooses which facts
  it tells. Some facts are never optional: a message sent in a step without a
  ping, a schedule, or a report of completion fails the test even when the
  story does not mention sending.

## Alternatives Considered

- **A database per chat.** The strongest seal, but it multiplies migrations,
  backups, and search, and makes the owner library awkward. A required scope
  with a filter in SQL, a recorder, and an import ban gives a testable seal.
- **A separate message store beside `records`.** Avoids a table rebuild but
  needs a second search index and second versions of view, summarize, and
  backup.
- **A separate scheduler process.** Isolates the timer but adds a second
  writer to SQLite and a second thing to start and watch.
- **Patterns only, no model, for requests.** Predictable, but it cannot cover
  free phrasing in Ukrainian and English. Patterns stay as the first step.
- **Model tool calling.** Lets the model choose and run tools in a loop. The
  goal requires refusal before any tool runs, and one validated request is
  easier to prove safe.
- **Model-written HTML reports.** More flexible, but chat text could inject
  script, and the two-screen limit could not be enforced.

## Consequences

- Phase 2 answers in the owner's private chat keep reaching CLI notes and
  indexed files. Shared chats do not.
- Existing tests that build the assistant must name an owner. That is test
  setup; their assertions stay.
- Version 5 rebuilds the `records` table. Existing Telegram records are
  filled into `message_sources` from their stored provenance. Their author is
  known only for private chats, and their capture time stands in for the sent
  time. An older checkout cannot open a version 5 database, so the owner
  should back up before the first start.
- New tables are covered by the existing backup. The spool is not, so backup
  must report a spool that is not empty.
- Interpreting a request costs one more model call per ping. On a slow local
  model that is noticeable; commands avoid it.
- With a cloud model, retrieved chat text goes to the vendor. The usage guide
  must say so beside the setting.
- At-least-once delivery can repeat a reminder or a reply after a crash.

## Validation

- The stories in `tests/assistant/` and the contract tests for each
  interface.
- Existing Phase 1 to 3 tests stay green.
- A migration test opens a version 4 database with Telegram, CLI, and audio
  records.
- Live smoke tests are listed in `docs/plans/telegram-assistant-build.md`.
- Revisit when semantic retrieval is planned, when a second process must
  write to the store, or when untrusted chats become a supported use.
