# Technical Debt Register

Status: Active  
Last reviewed: 2026-12-25

This register tracks deliberate shortcuts, maintainability risks, and deferred
quality work. Planned features are not technical debt unless an existing
implementation creates a concrete future cost or risk.

## Prioritization

| Severity | Meaning | Required response |
| --- | --- | --- |
| `critical` | Active security, privacy, data-loss, or delivery risk. | Stop affected work and resolve immediately. |
| `high` | Material reliability or architecture risk that compounds quickly. | Resolve before the affected phase completes. |
| `medium` | Real maintenance or migration cost with a workable current path. | Review at each phase boundary and repay when its trigger occurs. |
| `low` | Local inconvenience or minor inconsistency. | Repay opportunistically; do not block user value. |

## Debt Items

| ID | Area | Severity | Status | Debt and impact | Repayment trigger | Target |
| --- | --- | --- | --- | --- | --- | --- |
| TD-001 | Tooling | `low` | `accepted` | Bootstrap validation and Codex capture utilities are Python while TypeScript is the preferred application language. Maintaining two languages adds minor setup and cognitive cost. | A Python utility needs substantial feature work, shared models with the TypeScript CLI, or causes onboarding friction. | Reassessed at Phase 1 approval; retain until the trigger occurs. |
| TD-002 | Delivery | `medium` | `open` | Work currently commits directly to `master`, reducing independent review and rollback isolation. Phase 1 recovery and personal-data changes required repeated independent review, so the original repayment trigger has occurred. | Trigger met during Phase 1 backup/restore acceptance. | Introduce branch/PR delivery before Phase 2 implementation or the next operational, migration, or personal-data change. |
| TD-003 | Automation | `low` | `resolved` | Repository tests and knowledge validation were local-only, allowing broken code or documents to be pushed unnoticed. GitHub Actions now enforces lint, typecheck, tests, build, CLI smoke checks, Python tests, repository validation, and whitespace checks. | Trigger met when the first executable CLI and stable validation commands existed. | Resolved in Phase 0 by commits `0f00730` and `f67d459`; CI runs `27936321778` and `27936349931` passed. |
| TD-004 | Roadmap | `low` | `accepted` | Mermaid phase labels duplicate the authoritative phase table and can drift. | A drift occurs, phase count grows materially, or the status CLI needs structured roadmap parsing beyond the agreed table format. | Reassessed at Phase 1 approval; retain until the trigger occurs. |
| TD-005 | Telegram | `low` | `resolved` | Phase 3 recall/summarize/view paths scope inconsistently by workspace: `recall` scopes `listRecords` to the originating chat/thread, but summarize-recent (`ask.ts` `summarizeRecords`), `/show <id>`, and `view:<id>` resolve records by id with no workspace filter. Harmless under the current single-user, single-allowlist deployment, but a multi-tenant or shared-chat deployment could surface another workspace's records. | Trigger met by the Phase 9 family and group chats. | Resolved in Phase 9, chunk 1 (ADR-0009 §1). Every read that serves a chat goes through `ChatMemory`, which requires a chat scope and applies it in SQL; `/show`, summaries, and both buttons included. Evidence: `tests/paios/chat-memory.test.ts` and `docs/plans/telegram-assistant-build.md`. |
| TD-006 | Telegram | `low` | `accepted` | `parseCallbackPayload` (`messaging.ts`) bounds payloads by JS string length (`> 64`, UTF-16 code units) while the comment cites Telegram's 64-*byte* `callback_data` cap. Not exploitable today: valid payloads are `view:`/`sum:` + `[A-Za-z0-9-]+` (ASCII, 1 byte/char), so length equals byte count. | A future callback action allows non-ASCII payload content. | Switch the bound to a byte count (`Buffer.byteLength`) or correct the comment to say "length" if payloads stay ASCII-only. |
| TD-007 | Telegram | `low` | `accepted` | `formatRecordView` (`recall.ts`) bounds the record body to `maxChars` but the header and `…(truncated)` marker are not counted against that budget, so the returned string slightly exceeds `maxChars`. No real risk: the default (3500) plus a short header stays well under Telegram's 4096-char message limit. | The default `maxChars` is raised close to 4096, or the header grows materially. | Subtract the header/marker length from the body budget. |
| TD-008 | Telegram | `medium` | `open` | **Phase 3.1 conversational-UX polish backlog** — post-acceptance walkthrough (2026-06-24) surfaced real usability gaps that do not break the grounding guarantee but reduce daily usefulness: (a) the recency list shows record ids + filenames, not human-readable content snippets; (b) ask-vs-capture is undiscoverable — partly repaid in Phase 9, chunk 2: a question is now recognized by its form; bare `help`/`start` are not recognized (only `/help`); (c) no record-delete CLI command exists, so accidental/junk captures are permanent; (d) grounded ask is lexical, not recency-aware, so "my last voice note" cannot resolve "last"; (e) lexical retrieval misses morphological variants ("freedom" vs "feel free", "dancing" vs "dance"); (f) assist multi-turn context can bleed across unrelated topic switches; (g) summaries of Ukrainian sources render in English. | When a Phase 3.1 polish pass is scheduled, or any item starts blocking daily use. | Triage into a Phase 3.1 plan: snippet-ize recall + hide ids; accept bare `help`/question-phrasing hint; add a guarded record-delete; wire recency into ask or route "last/recent X" questions through `listRecords`; consider stemming/normalization for lexical recall; bound assist context on topic change; strengthen same-language summary. Evidence: `docs/sessions/2026-06-24-phase-3-conversational-recall.md`. |
| TD-009 | Telegram | `low` | `accepted` | The form of a message (`telegram/intent.ts`) no longer decides what is asked for; since Phase 9, chunk 4 the request interpreter does. The form rule still sets the role a message is stored with before the model reads it. If the model is unavailable, that first guess stays: a statement that opens with a question word and has no comma ("Як приїду подзвоню") is then stored as a request and not found by search. | The owner misses a statement in search that was sent while the model was away. | Read the message again once the model is back, and correct the role only. Chunk 5 can repeat a request but does not do so here: the sender was already told that the message was not read as a request, and a late action would surprise them. |
| TD-010 | Telegram | `low` | `accepted` | The caption of a voice message, audio file, or document is stored only when the file itself could not be stored. A message has one record, and that record holds the file's text. | A story or the owner needs captions of stored files in search. | Store the caption next to the transcript, for example as the record's title. |
| TD-011 | Telegram | `low` | `resolved` | A permitted request for a tool that was not built yet answered that it was not available. | Phase 9, chunk 13 built the last such tool. | Done on 2026-12-25: every request has its tool, and `notAvailable` is deleted. |
| TD-012 | Models | `medium` | `accepted` | The stop before paid Claude credits rests on what Claude Code reports with each answer. The first question after a start knows nothing yet, and the owner's other sessions can fill a window between two questions. With extra usage turned on in the account, a question can then spend paid credits before PAIOS stops. Claude Code has no switch that refuses credits. | Claude Code gets such a switch, or can report the usage without asking a model. | Use the switch and drop the 90 % reserve. Until then the owner turns extra usage off in the account; `HOW_TO_USE.md` says so. |
| TD-013 | Models | `medium` | `accepted` | `codex exec --json` does not report the usage, so PAIOS cannot stop before credits bought for Codex are spent. It only recognizes a reached limit, by its English text, and reads the reset time from that text. | Codex reports the usage or typed errors in its events, or the wording changes. | Read the typed values, and stop as with Claude Code. |
| TD-014 | Models | `medium` | `accepted` | The check of the tools that Codex offers uses a made-up sign-in and the model list built into Codex. The real account may be served another list, with other tools. As a second guard, an answer is rejected if Codex reports that it did anything but answer, but by then it has done it, inside a read-only sandbox. | Codex can turn all tools off with one flag, or the owner's account behaves differently from the check. | Replace the check with the flag. |
| TD-015 | Reports | `low` | `accepted` | Charts are lettered with DejaVu Sans only (ADR-0010). It has no emoji and no Chinese, Japanese, or Korean letters: emoji are taken out of the labels, the others show as empty boxes. | Somebody in the family writes in such a script, or labels made of emoji alone matter. | Add a pinned font for that script to `src/paios/reports/paint-chart.ts`. |
| TD-016 | Storage | `low` | `resolved` | A history import ran in one go inside the bot's process, and the bot did nothing else meanwhile. | Phase 9, chunk 11 built the import in batches. | Resolved in Phase 9: `telegram/history-import.ts` stores 200 messages at a time and lets other work run in between. One batch still holds the process for about 80 ms on an idle machine and for up to about a second on a heavily loaded one. Evidence: `tests/paios/history-import.test.ts`. |
| TD-017 | Storage | `low` | `accepted` | A search in a chat with 100,000 messages takes about 1 s, because every match is ranked before the best are taken. | A chat gets that large and its answers feel slow because of the search. | Rank only the newest matches, or measure an index by chat. |
| TD-018 | Telegram | `low` | `accepted` | A forwarded message is stored under the name of the person who forwarded it, without a mark. It gives no orders and teaches no preferences, but a list of sources shows the wrong author. | An answer misleads somebody about who said something. | Store the original author, or a mark, next to the message and show it with the source. |
| TD-019 | Storage | `low` | `accepted` | `recordProcessingAttempt` and `listProcessingAttempts` in `knowledge/processing-attempts.ts`, and `listRecords` in `knowledge/records.ts`, are used only by tests since the assistant reads through `ChatMemory`. | Someone changes one of these files next. | Move the tests to what the program uses and delete the three. |
| TD-020 | Telegram | `low` | `accepted` | A summary has a size budget and says what it left out, but an answer to a question does not. It gives the model the whole text of up to five records, so with very long records the local runtime cuts the prompt and the reply does not say so. | An answer misses something that is in a long document it names as its source. | Give the model the passages around the words found instead of whole records, and say when something was left out. |

## Status Definitions

- `open`: accepted debt awaiting prioritization or repayment.
- `accepted`: consciously retained until its trigger occurs.
- `in-progress`: repayment work has started.
- `resolved`: repayment is verified; retain the row for history.
- `obsolete`: the affected implementation was removed or replaced.

## Rules

- Give each item a stable ID.
- Record impact and a concrete repayment trigger; avoid vague “clean up later”
  entries.
- Link debt repayment to requirements, ADRs, plans, commits, or audits when work
  begins.
- Review critical/high items continuously and all items at roadmap reviews.
- Do not use this register as a general feature backlog.
