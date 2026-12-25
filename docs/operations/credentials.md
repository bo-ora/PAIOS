# Credentials & Access Inventory

Status: Active
Last updated: 2026-12-25

This is the single authoritative, **value-free** list of every credential or
access PAIOS needs to operate. It records, for each secret: what it is, the
variable name, the expected format, where the real value is stored, and how to
obtain or rotate it. Real values are never written here.

## Where Secrets Live

- **Single store (current):** all real secret values go in `.local/secrets.env`,
  a `KEY=value` env file under the git-ignored `.local/` tree. One file, one
  place to look.
- **Committed template:** `.env.example` lists the variable names with safe
  placeholders. Create the store with:

  ```bash
  mkdir -p .local
  cp .env.example .local/secrets.env   # then edit in real values
  chmod 600 .local/secrets.env
  ```

- **Never committed:** `.local/` and `.env*` (except `.env.example`) are
  git-ignored. Do not place real secrets anywhere else in the repository.
- **Future:** a dedicated secrets manager may replace the flat file later. The
  variable names below are the stable contract and should not change when that
  happens.

## Inventory

| Credential | Variable | Format | Stored in | How to obtain / rotate |
| --- | --- | --- | --- | --- |
| Telegram bot token | `TELEGRAM_BOT_TOKEN` | `<digits>:<35-char base64-ish>` | `.local/secrets.env` | Create via [@BotFather](https://t.me/BotFather) `/newbot`; rotate with `/token`. Phase 2. |
| Telegram allowlist | `TELEGRAM_ALLOWED_CHAT_IDS` | comma-separated numeric chat/user IDs | `.local/secrets.env` | Chats the bot listens to whoever added it. Optional when the owner is set. Get a numeric user ID from [@userinfobot](https://t.me/userinfobot). Not strictly a secret, but it gates access, so it lives with the token. Phase 2. |
| Telegram owner | `TELEGRAM_OWNER_ID` | one numeric user ID (not a group) | `.local/secrets.env` | The same numeric ID as above, for the owner only. Not a secret, but it decides who may add the bot to groups and which chat may read the owner's terminal notes and indexed files. Required unless the allowlist is set; without it no chat can read them. Phase 9. |
| Telegram trusted people | `TELEGRAM_TRUSTED_PEOPLE` | comma-separated `alias:user_id` pairs | `.local/secrets.env` | Optional. The alias is one word of your choice; the numeric ID is found as above. Not a secret, but it is personal data, and it gives no rights. Phase 9. |
| Google client | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `<digits>-<letters>.apps.googleusercontent.com`, and a string | `.local/secrets.env` | Optional, for the calendar and email. From your own Google project, see [below](#connect-google-calendar-and-email). Both are needed. Phase 9. |
| Google refresh token | `GOOGLE_REFRESH_TOKEN` | string | `.local/secrets.env` | Written by `./paios assistant google-login`; never copy it by hand. Run the command again to replace it. To end the access, remove the app at [myaccount.google.com/connections](https://myaccount.google.com/connections) and delete the line. Phase 9. |

### Connect Google calendar and email

PAIOS uses a Google project of your own, so no other company stands between it
and your calendar and email. It asks for two rights:

- `https://www.googleapis.com/auth/calendar.events.owned`: to see, create,
  change, and delete events in calendars you own. PAIOS only reads and creates
  events, in your main calendar.
- `https://www.googleapis.com/auth/gmail.readonly`: to read all your email. It
  cannot send, change, or delete any. PAIOS asks Gmail only for the sender, the
  subject, and the time of unread mail in the inbox. Google has a narrower right
  without the text of mails, but it does not allow a search by date.

Whoever has the refresh token has these rights, so keep `.local/secrets.env`
private.

1. Open <https://console.cloud.google.com/auth/overview/personal>, signed in with
   the Google account that has the calendar and the email. Create a new project for PAIOS.
   Personal mode cannot be undone for a project.
2. Choose **Desktop app**, accept the terms, and continue.
3. Copy the client ID and the client secret into `.local/secrets.env` as
   `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Google shows the whole secret
   only at this moment.
4. In the same project, open **APIs & Services > Library**, find **Google
   Calendar API**, and enable it. Do the same with **Gmail API**.
5. Sign in, on this machine:

   ```bash
   ./paios assistant google-login
   ```

   Open the address it prints in a browser on this machine and allow both rights.
   If one is left out, the sign-in is refused and nothing is saved.
6. Run `./paios telegram doctor` and see "Google calendar and email:
   configured". If the assistant is running, restart it with
   `./paios assistant stop` and `./paios assistant start`.

**If you connected the calendar before email was added,** the calendar keeps
working, and email answers that it needs a new sign-in. Enable the Gmail API and
repeat steps 5 and 6.

**Why Personal mode.** Only the account that made the project can sign in, there
is no review by Google, and the sign-in does not end after seven days. In a
project of the type "External" with the status "Testing", Google ends every
refresh token **after 7 days**. If Personal mode is not offered to you, use
"External" and press **Publish app**; Google then warns that the app is not
verified when you sign in. With a work or school account, the administrator may
forbid the access.

**When you must sign in again.** Google ends a refresh token when you remove the
access, when you change the password of the account (because the sign-in covers
email), when it was not used for six months, when more than 100 newer ones were
made for the same project and account, or when an administrator's rule says so.
The bot then answers that the sign-in does not work any more.

Sources, read 2026-12-24:
[token expiration](https://developers.google.com/identity/protocols/oauth2#expiration),
[Personal mode](https://support.google.com/cloud/answer/15549945),
[Calendar scopes](https://developers.google.com/workspace/calendar/api/auth),
[Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes).

### Sign-ins kept by other programs

PAIOS neither stores nor reads these. It starts the program, and the program
uses its own sign-in.

| Sign-in | Needed for | Kept by | How to obtain / rotate |
| --- | --- | --- | --- |
| Claude subscription | `PAIOS_MAIN_MODEL=claude-subscription`, `/model claude-subscription` in a chat, or `PAIOS_WEB_SEARCH=claude-subscription` | Claude Code | Run `claude` in a terminal and send `/login`; end it with `/logout`. |
| ChatGPT subscription | `PAIOS_MAIN_MODEL=codex-subscription`, or `/model codex-subscription` in a chat | Codex | `codex login`; end it with `codex logout`. |

Do not add `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`. PAIOS does not pass them on,
because they would be billed instead of the subscription.
`CLAUDE_CODE_OAUTH_TOKEN`, a sign-in token of Claude Code, is handed on if it is set. It
is a secret and not needed after `/login`.

## Non-Secret Local Configuration

These are machine-specific but not secret; they belong in local config or
environment, not in this inventory's secret store unless convenient:

- `OLLAMA_HOST` — local Ollama endpoint (default `http://127.0.0.1:11434`).
- `PAIOS_SYNTHESIS_MODEL` — override for the Phase 2 local answer-synthesis
  model; default is recorded in the Phase 2 architecture ADR.
- `PAIOS_TIME_ZONE` — time zone name such as `Europe/Kyiv`, for "today" and the
  dates of sources (default: the zone of the machine). Phase 9.
- `PAIOS_MAIN_MODEL` — `local` (default), `claude-subscription`, or
  `codex-subscription`, for the owner's private chat. Phase 9.
- `PAIOS_CLAUDE_MODEL`, `PAIOS_CODEX_MODEL` — the model asked for through each
  subscription (defaults `sonnet` and `gpt-5.5`). Phase 9.
- `PAIOS_WEB_SEARCH` — `claude-subscription`, or empty (default) to keep web
  search off. It uses the sign-in and the model of Claude Code. Phase 9.
- `PAIOS_DATA_ROOT` — folder for everything PAIOS remembers; default
  `.local/paios/knowledge`
- `PAIOS_FFMPEG_PATH`, `PAIOS_WHISPER_CLI_PATH`, `PAIOS_WHISPER_MODEL_PATH` —
  Phase 1 audio toolchain paths (see development-environment.md). For Phase 3
  (Conversational Recall), point `PAIOS_WHISPER_MODEL_PATH` at the chosen voice
  tier: `ggml-large-v3-turbo-q5_0.bin`, selected from the 2026-06-24 live A/B on
  real Ukrainian voice notes (most accurate of five tiers on this CPU at
  ~2.9 s/note; see ADR-0008 and the session evidence). Language is auto-detected
  (no fixed `-l` flag; Ukrainian + English). Plain `large-v3` (non-turbo) stays
  unused (too slow on this CPU).

## Adding a New Credential

When a new access is introduced:

1. Add a row to the **Inventory** table above (name, variable, format, storage
   location, how to obtain/rotate).
2. Add the variable with a safe placeholder to `.env.example`.
3. Read the real value from `.local/secrets.env`; never hard-code it.

Host tools and binaries are tracked separately in `Brewfile` /
`scripts/bootstrap.sh` / `development-environment.md`, not here.
