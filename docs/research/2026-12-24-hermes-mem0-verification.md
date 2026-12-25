# Research: Hermes Agent and Mem0 Verification

Date: 2026-12-24
Status: Decided — Hermes and Mem0 rejected on 2026-12-24; the existing PAIOS
assistant is extended instead (`docs/requirements/telegram-assistant-goal.md`)

Read-only documentation and source review for the goal in
`docs/requirements/telegram-assistant-goal.md`. Nothing was installed or run.
Pages were read through a summarizing fetcher and some long pages were
truncated, so every item marked "confirm" must be checked against the
installed source before the build relies on it. Hermes v1.1.0 was released on
2026-12-23, so documentation may still be moving.

## Sources

- Hermes Agent: <https://github.com/NousResearch/hermes-agent> (MIT),
  documentation at <https://hermesagent.com/docs>. The earlier host
  `hermes-agent.nousresearch.com` redirects there.
- Mem0 Hermes plugin:
  <https://github.com/mem0ai/mem0/tree/main/integrations/hermes-plugin-mem0>
- Telegram: <https://core.telegram.org/bots/faq>,
  <https://core.telegram.org/bots/api>

## Findings That Change the Plan

1. **Stock Mem0 memory is per person, not per chat.** The plugin filters
   searches by `user_id` only and never reads the chat identity. A fact
   learned in one chat is recallable by the same person in any other chat.
   Chat isolation needs a custom memory provider plugin keyed on the chat.
   Hermes allows one external provider, so the custom one replaces the stock
   one; it can still use the Mem0 open-source library underneath.
2. **Hermes has no per-person tool permissions.** Only slash commands can be
   gated per user. The `pre_tool_call` hook can block a tool and fails
   closed, but receives no sender identity. A permission plugin must capture
   the sender in `pre_llm_call` or `pre_gateway_dispatch` and correlate by
   session or turn id. That correlation is undocumented: confirm by test.
3. **Several built-ins bypass a memory seal** and must be removed from the
   Telegram toolset or disabled:
   - the built-in memory files, always active beside any provider;
   - `session_search`, full-text search over every session;
   - terminal and file tools, which can read `~/.hermes` directly. The
     default Telegram toolset is "full tools including terminal".
4. **Claude subscription login is restricted.** Hermes documents it as
   working only on a Claude Max plan with purchased extra usage credits; a
   Pro plan cannot use it. An entry-level Claude subscription therefore
   cannot drive Hermes. The alternative is an API key.
5. **Codex subscription login exists** (`hermes auth add openai-codex`), but
   plan eligibility and usage accounting are not documented.
6. **A local agent model needs at least 64,000 tokens of context**, set on
   the Ollama server.
7. **Google Calendar and Gmail** come from an optional skill that needs the
   owner's own Google Cloud project and a desktop OAuth client, or from an
   MCP server.
8. **Group approvals are not per person.** Any admitted chat member can
   answer a pending approval prompt, so approvals cannot serve as a
   permission control.

## Findings That Support the Plan

- **Passive observation exists.** `observe_unmentioned_group_messages`
  appends unaddressed messages from allow-listed chats to the chat
  transcript without dispatching the agent. Confirm whether these reach the
  memory provider; probably not, so the custom provider or a
  `pre_gateway_dispatch` hook must store them.
- **Default deny.** The gateway rejects users not on an allow-list
  (`TELEGRAM_ALLOWED_USERS`, `TELEGRAM_ALLOWED_CHATS`, and group variants).
- **Memory provider interface.** A plugin under `$HERMES_HOME/plugins/<name>/`
  subclasses `MemoryProvider`. `initialize()` is documented to receive
  `platform`, `user_id`, `chat_id`, and `gateway_session_key`; `sync_turn`
  receives `turn_author`. `prefetch` receives only `session_id`. Confirm in
  source that `chat_id` is present and that one provider instance serves
  exactly one chat session.
- **Mem0 open-source mode runs locally**: Ollama for the model
  (`llama3.1:8b` default) and embeddings (`nomic-embed-text`), embedded
  Qdrant on disk, no Docker. Set `MEM0_TELEMETRY=false`.
- **Scheduling.** Built-in cron delivers to a specific Telegram chat, stores
  jobs on disk, and catches up a missed recurring job once. Reminders are
  one-shot jobs; a one-shot missed by more than 120 seconds is dropped,
  which conflicts with the late-reminder story and needs custom handling.
- **Service.** `hermes gateway install` creates a launchd agent. It runs only
  while the user is logged in and the laptop is awake.
- **Voice** is transcribed locally with faster-whisper when the speech
  provider is `local`.
- **Files.** A `MEDIA:/path` tag in a reply sends the file to the chat.
- **Extension without forking.** Plugin hooks, gateway hooks, and MCP servers
  are supported.
- **Telegram.** Privacy mode is on by default; an admin bot or a bot with
  privacy mode off receives all messages. Bots download files up to 20 MB.
  Updates are kept at most 24 hours, so messages sent while the bot is down
  longer than a day are lost.

## Not Settled

- Anthropic's and OpenAI's own terms on using a consumer subscription for an
  always-on bot were not read.
- Which web search backends Hermes uses and whether one works without a paid
  key.
- Install size is not documented; estimated 0.5 to 1.5 GB for Hermes with
  its pinned Python, Node.js, FFmpeg, and Chromium, plus about 5 GB of
  Ollama models.
- Fact-extraction quality of Mem0 on a small local model.

## Install Steps as Documented

| Item | Source | Command |
| --- | --- | --- |
| Hermes Agent v1.1.0 | `github.com/NousResearch/hermes-agent` | `curl -fsSL https://hermesagent.com/install.sh \| bash`, with `--skip-browser --skip-computer-use --non-interactive` available |
| Gateway service | same | `hermes gateway install`, `hermes gateway start` |
| Mem0 library | `github.com/mem0ai/mem0` | `hermes plugins install mem0` for the stock plugin; the custom provider depends on `mem0ai` directly |
| Ollama and models | `ollama.com` | `ollama pull llama3.1:8b`, `ollama pull nomic-embed-text` |
| Google skill | Hermes skills | `hermes skills install official/productivity/google-workspace` |

## Consequences for the Goal

- The decision "do not build a custom memory provider" cannot hold as
  written. A thin chat-scoped provider and a permission plugin are required
  custom code. Honcho was not evaluated for chat scoping.
- "Runs on an entry-level Claude Code subscription" is not achievable
  through Hermes today. Options: Codex subscription, an API key, or a local
  model.
- The Telegram toolset must be cut down to what the stories need, and
  terminal access must stay out of chats.
