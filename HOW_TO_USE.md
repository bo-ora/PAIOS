# How to Use PAIOS

This file lists only scenarios that are implemented and verified. Run commands
from the repository root.

## Set up a new machine

These steps lead from a clean machine to a bot that answers in Telegram. Do them in
order. A test runs the commands of the numbered steps on a clean copy of PAIOS; only
downloads and Telegram are replaced there. If you move PAIOS from another machine, read
[Move to another machine](#move-to-another-machine) first.

### What you need first

- A machine with macOS, or with Linux and systemd, that stays on. The local model needs
  about 8 GB of memory, and everything together about 10 GB of disk space.
- On macOS: [Homebrew](https://brew.sh) and [nvm](https://github.com/nvm-sh/nvm). Follow
  their own instructions, then open a new terminal.
- On Linux: `git`, `curl`, and Python 3.9 or newer from the package manager, and
  [nvm](https://github.com/nvm-sh/nvm). Then open a new terminal.
- Your name in Git. The check of the machine asks for it:
  `git config --global user.name "Your Name"` and
  `git config --global user.email "you@example.com"`.
- A copy of the repository, made with `git clone`. On macOS keep it out of Documents and
  Desktop, where programs without a terminal may not read. Open a terminal in its folder.
- Telegram on your phone or computer.

### 1. Install the programs and build PAIOS

#### On macOS

```bash
scripts/bootstrap.sh
```

This installs the programs listed in `Brewfile` and the right Node.js, builds PAIOS, and
checks the machine. It can be run again at any time.

#### On Linux

```bash
nvm install
npm ci
npm run build
./lde.sh
curl -fsSL https://ollama.com/install.sh | sh
```

The last line installs Ollama, which runs the local model, as a service.

Both ways end the check with `Summary: 0 failure(s)`. Warnings are about optional tools.
Open a new terminal in the same folder, so that it finds the new programs. If
`node --version` does not say 24 or newer there, run `nvm alias default 24` and open
another one.

### 2. Get the local model

#### On macOS

Let Ollama run now and at every login:

```bash
brew services start ollama
```

#### On both

```bash
ollama pull llama3.1:8b
```

This downloads about 5 GB. If it cannot connect, wait a few seconds and repeat it.

### 3. Get the voice model

Skip this step if voice messages need not become text.

```bash
mkdir -p .local/models
curl -fL -o .local/models/ggml-large-v3-turbo-q5_0.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin
```

This downloads about 0.6 GB. On macOS the two programs it needs are installed already. On
Linux, install `ffmpeg` with the package manager, build `whisper-cli` from
[whisper.cpp](https://github.com/ggml-org/whisper.cpp), and put its path into
`PAIOS_WHISPER_CLI_PATH` in the next step.

### 4. Make the bot and fill in the settings

1. In Telegram, write `/newbot` to [@BotFather](https://t.me/BotFather) and answer its
   questions. It gives you a token.
2. Write to [@userinfobot](https://t.me/userinfobot). It answers with your numeric id.
3. Create the settings file. An existing one is kept:

```bash
mkdir -p .local
test -f .local/secrets.env || cp .env.example .local/secrets.env
chmod 600 .local/secrets.env
```

Open `.local/secrets.env` in an editor and fill in these lines. Remove the `# ` in front
of a line that has it:

- `TELEGRAM_BOT_TOKEN`: the token from @BotFather.
- `TELEGRAM_OWNER_ID`: your own numeric id.
- `PAIOS_TIME_ZONE`: the name of your time zone, such as `Europe/Kyiv`.
- `PAIOS_WHISPER_MODEL_PATH`: remove only the `# `, if you did step 3.

Everything else can wait. The whole list is under
[Use the Telegram assistant](#use-the-telegram-assistant).

### 5. Check the setup

```bash
./paios telegram doctor
```

The last line is:

```text
Assistant: ready
```

Otherwise a line above says what is missing and what to run. Repeat until it is ready.

### 6. Start the assistant

```bash
./paios assistant start
```

It prints:

```text
Environment check: passed
Knowledge store: open
Local model service: reachable
Scheduler: running
Bot: connected
ready
```

Now open your bot in Telegram, press Start, and write something to it. It answers. The
first answer takes longer, because the model has to be loaded.

### 7. Let it start by itself

```bash
./paios assistant autostart on
```

From the next login on, the bot starts without you. See
[Start with the machine](#start-with-the-machine).

### What to do next

- Add the bot to the family group: [Groups](#groups).
- Give people names and rights: [People and permissions](#people-and-permissions).
- Bring in older messages: [Import the history of a chat](#import-the-history-of-a-chat).
- Connect Google: [Calendar](#calendar), [Email](#email), and the
  [Morning brief](#morning-brief).
- Use a subscription instead of the local model: [Choose the model](#choose-the-model).

## Move to another machine

This also works for a rented server with Linux. Whoever runs that server can read what is
on it, and the local model needs its memory there too. Never let two machines run the
same bot: Telegram gives each message to only one of them.

On the old machine, stop the bot for good and pack its memory. If `PAIOS_DATA_ROOT` is
set in your settings, add `--data-root` with that folder to the last command:

```bash
./paios assistant stop &&
./paios assistant autostart off &&
./paios knowledge backup "$HOME/paios-backup"
```

Each command runs only if the one before it succeeded. If `stop` says that the assistant
is still finishing its work, wait a little and run all of it again. If the last one
says that messages wait outside of the backup, start and stop the assistant once and
pack again, into a new folder.

Bring two things to the new machine over a connection you trust: the folder
`paios-backup` into your home folder, and the file `.local/secrets.env` into the same
place in the new copy of the repository. Both are private. If the settings hold paths of
the old machine, change them.

On the new machine do steps 1 to 5 of [Set up a new machine](#set-up-a-new-machine). Your
settings file is kept. Then, before step 6, unpack the memory. If the settings you brought
along set `PAIOS_DATA_ROOT`, put that folder in both commands instead of
`.local/paios/knowledge`; the assistant would otherwise start with an empty memory:

```bash
mkdir -p .local/paios/knowledge &&
./paios knowledge restore "$HOME/paios-backup" --data-root .local/paios/knowledge
```

Go on with steps 6 and 7. Messages, people, permissions, preferences, reminders, and the
time of the brief are all there. Then:

- Sign in again to Claude Code or Codex, if you use a subscription. The Google sign-in
  moves with the settings.
- Files indexed with `knowledge index` are not in the backup. Index them again.
- When all works, delete `paios-backup` on both machines, and the data on the old one.

## Update PAIOS

If `PAIOS_DATA_ROOT` is set in your settings, put that folder in the `cp` command instead
of `.local/paios/knowledge`.

```bash
./paios assistant stop &&
mkdir -p "$HOME/backups" &&
cp -R .local/paios/knowledge "$HOME/backups/paios-knowledge-$(date +%Y-%m-%d-%H%M%S)" &&
git pull &&
npm ci &&
npm run build &&
./paios assistant start
```

Each command runs only if the one before it succeeded. If `stop` says that the assistant
is still finishing its work, wait a little and run all of it again.

Do not leave the copy out. A new version may change the format of the knowledge store.
The start then converts the store without asking, and an older PAIOS cannot open it any
more. When the new version works, delete the copy.

## Prepare the CLI

For work on PAIOS itself without the assistant, this is enough:

```bash
./lde.sh
npm ci
npm run build
```

`./lde.sh` checks the local machine without installing or changing anything.

## Check Project Status

Use the human-readable view after returning to the project:

```bash
./paios status
```

Use JSON when another script or tool needs the same project state:

```bash
./paios status --json
```

Both status commands are read-only. They summarize Git state, repository
validation, roadmap position, technical debt, the latest session, and the next
recorded action.

## Capture a Note

Pipe note content through stdin. This is the preferred form for multiline or
private text because the content does not appear in the command arguments:

```bash
printf '%s\n' \
  "Remember to compare Telegram voice-message retry behavior." |
  ./paios knowledge add-note --title "Telegram follow-up"
```

The command returns a stable record identifier and managed source reference:

```text
Captured note 00000000-0000-0000-0000-000000000000
Source: sources/notes/00000000-0000-0000-0000-000000000000.txt
```

For short non-sensitive content, `--text` is also available:

```bash
./paios knowledge add-note \
  --title "Short reminder" \
  --text "Test the local knowledge workflow."
```

Byte-identical content is rejected as a duplicate and reports the existing
record identifier.

## Inspect a Captured Record

Pass the identifier returned by `add-note`:

```bash
./paios knowledge show RECORD_ID
```

The output includes source type, title, state, capture time, managed source
reference, checksum, byte length, source adapter, and normalized text.

## Import a Markdown or Text Document

Import a UTF-8 Markdown or plain-text file:

```bash
./paios knowledge add-file docs/requirements/INITIAL.md
```

The original bytes are copied into managed local storage. Search uses separately
normalized UTF-8 text, so line-ending and Unicode normalization do not alter the
durable source. Other file formats and invalid or empty UTF-8 documents are
rejected.

Byte-identical content already captured as a note or file is reported as a
duplicate.

## Search Captured Knowledge

Search is deterministic, case-insensitive for ordinary Latin text, and returns
matching source excerpts rather than a generated answer:

```bash
./paios knowledge search "Telegram capture"
```

Use quotes for an exact phrase:

```bash
./paios knowledge search '"local knowledge"'
```

Each result includes its order, record identifier, source type, managed source
reference, capture time, numeric rank, and highlighted excerpt.

## Index a Repository or Directory

Index UTF-8 Markdown and plain-text files in place:

```bash
./paios knowledge index docs
```

Files are traversed in stable path order. PAIOS does not copy or modify indexed
files; their original paths remain authoritative. The command reports indexed,
unchanged, updated, skipped, missing, and failed counts. Unsupported files and
symlinks are skipped, and symlinks are never followed.

Run the same command again after files change or move. Unchanged files retain
their records, changed files update in place, and deleted or invalid sources are
marked failed so stale text no longer appears in search. A partial indexing
failure prints all counts and exits nonzero.

## Process the Local Inbox

Place Markdown and text files under the inbox next to the configured knowledge
data root, then process them in stable relative-path order:

```bash
mkdir -p .local/paios/inbox
printf '%s\n' "Inbox knowledge" > .local/paios/inbox/example.md
./paios knowledge ingest-inbox
```

Successfully imported files move to `.local/paios/inbox-processed/` only after
their durable records exist. Duplicate files also move when the matching
durable record already exists, which makes a rerun recover an interrupted move.
Unsupported entries and failed inputs remain in the inbox. Audio inputs are
captured before processing; missing configuration or a transcription failure
retains both the original inbox input and its durable pending or failed record
for a later retry.

## Import Audio for Local Processing

Import and locally transcribe a WAV, MP3, or M4A source:

```bash
./paios knowledge add-audio PATH
```

The command validates the media signature rather than trusting the filename,
stores the unchanged source under the configured data root, and records
detected container and codec metadata. When the configured local audio
dependencies are ready, it normalizes with FFmpeg, transcribes with
`whisper-cli`, records immutable implementation/model attempt metadata, and
makes the transcript searchable.

If configuration is missing or invalid, the command exits nonzero after
retaining a durable `pending` record and points to `knowledge doctor`. A
transcription failure retains a durable `failed` record and bounded diagnostic;
retrying the same managed record does not create a second record.

## Configure and Diagnose Local Audio Tools

PAIOS resolves FFmpeg and `whisper-cli` from `PATH` by default. Override either
executable and select the required local GGML model with environment variables:

```bash
export PAIOS_FFMPEG_PATH="/opt/homebrew/bin/ffmpeg"
export PAIOS_WHISPER_CLI_PATH="$HOME/src/whisper.cpp/build/bin/whisper-cli"
export PAIOS_WHISPER_MODEL_PATH="$HOME/.local/share/whisper/ggml-base.bin"
./paios knowledge doctor
```

Relative configured paths resolve from the repository root. The diagnostic
checks that both executables start within five seconds, reports their bounded
version output, validates that the model is a readable non-empty regular file,
and reports its filename, byte length, and SHA-256 checksum. It never downloads
dependencies or prints configured absolute paths.

The command exits zero only when all three dependencies are ready. Missing or
invalid dependencies are all reported in one run with the relevant
configuration variable.

The FFmpeg and `whisper-cli` adapters accept the detected media descriptor and
configured local model, use bounded subprocess timeouts, and remove temporary
audio and transcript files after success or failure. `add-audio` and inbox
processing reuse the same durable orchestration.

## Run the Opt-In Real Audio Integration Harness

The normal `npm test` suite remains deterministic, offline, and independent of
installed audio tools. The separate real-tool harness is disabled unless
explicitly enabled. It requires:

- `PAIOS_RUN_AUDIO_INTEGRATION=1` to opt in;
- `PAIOS_AUDIO_INTEGRATION_FIXTURE_PATH` pointing to a readable local audio
  file containing speech;
- `PAIOS_WHISPER_MODEL_PATH` pointing to a readable local GGML model;
- optional `PAIOS_FFMPEG_PATH` and `PAIOS_WHISPER_CLI_PATH` overrides, otherwise
  the executables resolve from `PATH`;
- optional `PAIOS_AUDIO_INTEGRATION_LANGUAGE`, default `auto`, using `auto` or
  a two- or three-letter lowercase language code;
- optional `PAIOS_AUDIO_INTEGRATION_TIMEOUT_MS`, default `600000`, applied to
  each FFmpeg or transcription subprocess.

Example:

```bash
export PAIOS_RUN_AUDIO_INTEGRATION=1
export PAIOS_AUDIO_INTEGRATION_FIXTURE_PATH="$HOME/test-audio/spoken-sample.wav"
export PAIOS_FFMPEG_PATH="/opt/homebrew/bin/ffmpeg"
export PAIOS_WHISPER_CLI_PATH="$HOME/src/whisper.cpp/build/bin/whisper-cli"
export PAIOS_WHISPER_MODEL_PATH="$HOME/.local/share/whisper/ggml-base.bin"
export PAIOS_AUDIO_INTEGRATION_LANGUAGE="en"
npm run test:audio-integration
```

The harness first checks the existing redacted audio diagnostics. It uses real
FFmpeg to derive disposable WAV, MP3, M4A, and Telegram-compatible OGG/Opus
inputs from the supplied fixture, then sends each through durable import,
normalization, real `whisper-cli` transcription, processing-attempt metadata,
and lexical search. All generated media, transcripts, and runtime records stay
under a temporary directory and are removed at the end. The harness never
downloads a tool, model, or fixture.

Without the opt-in variable or required local paths, the harness reports a
clear skip. Invalid language or timeout values fail with a configuration error.
This harness does not run the separate `tiny`, `base`, and `small` benchmark.

## Run the Opt-In Fixed-Sample Audio Benchmark

The fixed-sample benchmark is separate from normal tests and the real-format
integration harness. It is disabled unless explicitly enabled:

```bash
PAIOS_RUN_AUDIO_BENCHMARK=1 npm run benchmark:audio
```

The benchmark requires local `ffmpeg`, `whisper-cli`, `/usr/bin/say`,
`/usr/bin/time`, and `curl`. It generates the approved non-sensitive English
fixture with the macOS Samantha voice, normalizes it once to canonical 16 kHz
mono signed 16-bit PCM WAV, and temporarily downloads the official whisper.cpp
multilingual `ggml-tiny.bin`, `ggml-base.bin`, and `ggml-small.bin` models from
a pinned repository revision. Each model's approved byte length and SHA-256
checksum are verified before `whisper-cli` processes it.

For each model it runs one unmeasured warm-up followed by three sequential
measured transcriptions with language `en` and identical arguments. The report
includes tool versions, model byte lengths and SHA-256 checksums, fixture
duration and reference sentence, each wall time, median wall time, real-time
factor, maximum measured peak resident memory, normalized transcript, and word
error rate.

Optional configuration:

- `PAIOS_AUDIO_BENCHMARK_TIMEOUT_MS` sets the positive per-subprocess timeout;
  the default is `600000`.
- `PAIOS_AUDIO_BENCHMARK_ROOT` changes the ignored temporary model root; the
  default is `.local/paios-benchmark`.

The configured benchmark root must be outside the repository or ignored by
Git, and it must not already exist. The harness uses shell-free subprocesses
and removes only its known downloaded models, generated audio, transcripts,
and runtime directories after success or failure. Keep only a non-sensitive
aggregate report. Running the benchmark does not change the documented
production default model.

## Rebuild the Search Index

Recreate the derived FTS5 index from durable SQLite records:

```bash
./paios knowledge rebuild
```

Rebuild does not rewrite managed source files or record identifiers.

## Use the Telegram Assistant

[Set up a new machine](#set-up-a-new-machine) leads to a running bot. From then on:

```bash
./paios assistant start    # checks the setup and starts the bot in the background
./paios assistant status   # tells which part works and which does not
./paios assistant stop     # finishes the work in hand and stops
./paios assistant autostart on   # starts it whenever you log in; `off` ends that
./paios assistant demo     # the bot starts a guided tour in your group; `demo stop` ends it
```

`start` ends with `ready`. If something is wrong, it says what, and starts
nothing. The bot then runs until you stop it or the machine restarts; the terminal
can be closed. To have it come back after a restart, see
[Start with the machine](#start-with-the-machine). After a change of the
settings, stop it and start it again.

The settings live in `.local/secrets.env`, one `NAME=value` per line. Put a value
with spaces or special characters in single quotes. The `assistant` and `telegram`
commands read the file themselves, and it wins over a value set in the shell. The
`knowledge` commands do not. To check the voice settings of the file, run
`(set -a; . ./.local/secrets.env; ./paios knowledge doctor)`.

- `TELEGRAM_BOT_TOKEN`: the token from @BotFather.
- `TELEGRAM_OWNER_ID`: your numeric Telegram user id. Your private chat with
  the bot works at once, and you can add the bot to groups.
- `TELEGRAM_ALLOWED_CHAT_IDS`: more chats the bot listens to, whoever added it
  there. Optional when the owner id is set. Use it for the private chat of
  another person.
- `TELEGRAM_TRUSTED_PEOPLE`: names for people you know, as `alias:user_id`,
  separated by commas, such as `wife:222,son:333`. Optional. See
  [People and permissions](#people-and-permissions).
- `PAIOS_TIME_ZONE`: your time zone, such as `Europe/Kyiv`. It decides what
  "today" is, which date a source shows, and when a reminder is due. Without
  it, the zone of the machine is used.
- `PAIOS_MAIN_MODEL`: the model for your private chat. Without it, the local
  model is used. See [Choose the model](#choose-the-model).
- `PAIOS_CLAUDE_MODEL`, `PAIOS_CODEX_MODEL`: the names of the models to ask for
  through each subscription. Without them, `sonnet` and `gpt-5.5` are used.
- `PAIOS_SYNTHESIS_MODEL`: the local model that Ollama runs. Without it,
  `llama3.1:8b` is used.
- `OLLAMA_HOST`: the address of Ollama. Without it, `http://127.0.0.1:11434` is
  used.
- `PAIOS_WEB_SEARCH`: set it to `claude-subscription` to let the bot search the
  web. Without it, web search is off. See [Web search](#web-search).
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`: your Google
  calendar and email. Optional. See [Calendar](#calendar) and [Email](#email).
- `PAIOS_DATA_ROOT`: the folder for everything PAIOS remembers. Without it,
  `.local/paios/knowledge` is used.
- `PAIOS_WHISPER_MODEL_PATH`: the file of the voice model. Without it, voice
  messages are not turned into text.
- `PAIOS_FFMPEG_PATH`, `PAIOS_WHISPER_CLI_PATH`: where the two audio programs
  are. Without them, `ffmpeg` and `whisper-cli` are looked up on `PATH`.

`.env.example` has the same list as a template to copy.

Without an owner id, the bot hears only the listed chats, and a button works
only for a person whose own id is listed too.

### Start with the machine

Run `./paios assistant start` first and see it end with `ready`. Then:

```bash
./paios assistant autostart on
```

From then on the bot starts whenever you log in, without a terminal. After a
restart of the machine, log in; the bot takes up reminders and unanswered
messages where it stopped. The command itself starts nothing, so the bot that
runs now goes on as it is. `./paios assistant autostart off` ends it: the bot
does not start at the next login, and one that runs now keeps running.

- It writes one file that macOS or Linux reads at login:
  `~/Library/LaunchAgents/local.paios.assistant.plist` or
  `~/.config/systemd/user/paios-assistant.service`. No secret is in it.
- It uses only `.local/secrets.env` and the `PATH` of your terminal. If a setting
  exists only in the terminal, the command names it and changes nothing. Put it
  in the file and run the command again.
- Run `autostart on` again after you update Node.js, change `PATH`, or move the
  PAIOS folder.
- If the bot started this way crashes, it is started again within about a minute.
  If you stop it with `./paios assistant stop`, it stays off until the next login
  or until you start it.
- If it cannot start at login, `run/assistant.log` in the data directory says
  why. macOS may keep programs without a terminal out of folders such as
  Documents and Desktop; keep PAIOS somewhere else.
- On Linux the bot ends when you log out. `loginctl enable-linger` lets it start
  with the machine and run without a login.

### What PAIOS takes from the terminal

These belong to the system or to other programs, not to PAIOS. There is usually
nothing to set. PAIOS hands them on to the command line tool of a subscription,
and hides everything else from it:

- `PATH`: where programs such as `ollama`, `ffmpeg`, `claude`, and `codex` are.
- `HOME`, `USER`, `LOGNAME`, `TMPDIR`: who you are and where your files are.
- `TZ`, `LANG`, `LC_*`: the time zone and the language of the system.
- `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`: the proxy of your network,
  if it has one.
- `SSL_CERT_FILE`, `SSL_CERT_DIR`, `NODE_EXTRA_CA_CERTS`: extra certificates, if
  your network needs them. PAIOS itself uses only the last one, and only from the
  terminal; `autostart on` remembers its path.
- `CLAUDE_CONFIG_DIR`, `CODEX_HOME`: where the two tools keep their sign-in, if not
  in the usual place.
- `CLAUDE_CODE_OAUTH_TOKEN`: a sign-in token for Claude Code. It is a secret and not
  needed after `/login`.

### Private chats

Every message gets one reply. A question gets an answer, and a statement is
stored and confirmed. The model of the chat reads what you want, in English and
Ukrainian. Commands, a `?` or `/ask` in front, and the fixed phrases for lists
and summaries below work without that step.

If the model is not available or gives no usable answer, the bot stores your
message, says that it could not read it as a request, and does nothing else.

A forwarded message is only stored, whatever it says: somebody else wrote it, so the
bot takes no commands or requests from it. To have something done, write it yourself.

### Groups

The bot remembers what is said in a group and stays silent. It replies only
when somebody mentions it, replies to one of its messages, or names it in a
command, such as `/help@your_bot`. Voice messages are stored as text when
transcription is set up. A photo is stored by its caption. If the bot cannot
store a message, it says nothing in the group; the assistant's log shows it.
See [When something is down](#when-something-is-down).

To use the bot in a group:

1. In @BotFather, open the bot's settings and turn group privacy off.
   Otherwise Telegram delivers only commands and replies to the bot.
2. Add the bot to the group yourself. If somebody else adds it, it leaves and
   stores nothing. If the bot was already in the group when you changed the
   privacy setting, remove it and add it again.
3. If the bot missed that you added it, mention it once in the group.

To stop it, remove it from the group. What it stored stays on this machine.
When Telegram upgrades a group to a supergroup, the memory moves along. If the
group is in `TELEGRAM_ALLOWED_CHAT_IDS` and no owner id is set, put the new id
in the list as well.

An edited message changes the stored text. A note from a private chat is also kept as a
file, and that file keeps the first wording, on the disk and in every
`knowledge backup`. Editing a message therefore does not remove a password from there.
Telegram does not tell bots about deleted messages, so a deleted message stays in the
memory.

### Guided tour

The bot can show you what it does. It writes first, one small step at a time:
what the ability is, exactly what to write, and what to expect. When you have
tried a step and the bot has answered, the next step comes by itself, until
everything is shown.

Start it in one of two ways. Only the owner can.

```bash
./paios assistant demo
```

This needs a running assistant, `TELEGRAM_OWNER_ID`, and a group you added the
bot to. The tour goes to the group you added it to last, and the first step
arrives within some seconds. A group that the bot knows only from the list of
allowed chats is not chosen. Or send `/demo` to the bot in the group you want,
as `/demo@your_bot` or as a reply to one of its messages.

- `/demo next`, as a reply to the bot, skips the step it waits for. Use it when
  an answer failed or you do not want to try a step.
- `/demo stop`, or `./paios assistant demo stop` in the terminal, ends the tour.
  The bot is silent again.
- Only what you do counts. Other people can write and ask meanwhile; the tour
  waits for you.
- The tour survives a restart and goes on at the same step.
- There is one tour at a time. Starting it again in the same group shows the
  current step again; starting it in another group moves it there.
- The first step asks for a message without a mention. If nothing happens then,
  group privacy is still on: see [Groups](#groups). Removing the bot from the
  group ends the tour, so after you add it again, start the tour again with
  `/demo@your_bot` in the group or `./paios assistant demo`.

The texts of the tour are fixed; the tour itself asks no model. The steps you
try are ordinary requests and use the model of the chat. The tour shows silent
remembering, answers with sources, the sealed memory of a chat, the summary of
a day, reminders, voice messages, charts, and reports. Its last message names
what needs a setup first: calendar, email, the morning brief, web search, the
import of a history, profiles, and the choice of the model.

### People and permissions

The bot knows a person by the numeric Telegram user id, never by a name or by
what a message claims. You, the owner, may do everything. Everyone else starts
with `ask`, `web search`, and `reports`. The code checks the permission before
anything runs; the model has no say in it.

- `/permissions` shows what you may do. Everyone can send it.
- `/permissions wife` shows what that person may do. Only the owner can send it. The
  owner can also send `/permissions` as a reply to a message of that person.

An alias in `TELEGRAM_TRUSTED_PEOPLE` gives a person a name and no rights. It
also makes the person trusted: the bot learns their preferences and uses preferences in
chats with them; see [What it learns about you](#what-it-learns-about-you). So give an
alias only to people you trust in this way. For anyone else use a reply, as described
below. An alias is one word, and `owner` and `guest` are taken. A person can have
several, such as `wife:222,дружина:222`; the first one is shown.

Only the owner can change what a person may do. Write it to the bot, with the
alias; in a group, mention the bot:

- "allow calendar and reminders for wife"
- "forbid calendar for wife", "дозволь календар дружині"

There are `ask`, `web search`, `calendar`, `reminders`, `reports`, `email`, and
`import`.

A person without an alias is named by a reply. Reply to one of their messages in the
group and mention the bot: "@your_bot forbid web search", or "@your_bot allow calendar
for them". This does not make the person trusted, and the bot learns nothing about them.
The bot calls such a person "guest". You can also mention somebody who has no Telegram
username, by picking the name from the list that Telegram offers. An `@name` does not
work, because Telegram does not tell the bot whose it is; reply instead. A reply to a
forwarded message or to an anonymous administrator names nobody.

The bot answers with what the person may do now. The change works at
once and in every chat. If the message has a word the bot does not know here,
such as "until Friday", nothing changes and it says so. Aliases must be written
exactly as in the settings, so add the Ukrainian forms you use, such as
`дружина:222,дружині:222`. A forwarded message never changes permissions.

### Import the history of a chat

The bot hears only what is said after it joins. Older messages come in from an
export of Telegram Desktop. You, the owner, may import; another person needs the
`import` permission.

1. In Telegram Desktop open the chat, open its menu, and choose
   **Export chat history**.
2. Turn photos, videos, and other files off, choose **JSON** as the format, and
   export.
3. Attach the `result.json` in the chat that should remember the messages. In a
   group, mention the bot in the caption: `@your_bot import this`. In your private
   chat a caption is not needed.

The bot answers, for example, "Imported 2, skipped 0." The messages keep their
authors and dates and can be found only in the chat you attached the file to.
Check that it is the right chat: the bot does not compare the export with it, and
an import cannot be undone by a message.

- Skipped messages are those the chat remembers already, from an earlier import or
  because the bot heard them. So you can import a newer export of the same chat.
- Notices such as "joined the group" are not counted. Messages without text, such
  as photos, and the bot's own replies are left out, and the bot tells how many.
- Telegram gives a bot files up to 20 MB. For a longer history, export one period at
  a time and import each file.
- Export one chat, not the whole account. The bot refuses an account export.
- An old export without exact times is read on the clock of `PAIOS_TIME_ZONE`.
- Everybody in the group can open the file you attach there. It stays in Telegram;
  the bot does not keep the file.

A history of 20,000 messages took about 8 seconds in a test. The bot keeps
listening meanwhile.

### Calendar

The bot can add events to your main Google calendar. Connect it once, as
[credentials.md](docs/operations/credentials.md#connect-google-calendar-and-email)
describes, with `./paios assistant google-login`.

You may add events. Everyone else needs the `calendar` permission; their events
go to your calendar too. Ask in your own words:

- "add dentist on 12 January at 09:30 for an hour"
- "add piano lesson tomorrow from 18:00 to 19:30"

The bot confirms with the name, the date, the start and end, and the zone. Check
them: a model read your words. Without a length, the event lasts one hour; the
longest is 24 hours. If the name, day, time, or length is missing or unclear, the
bot asks and creates nothing. Send the whole request again with the missing part.

If Google fails, the bot says that the event was not created, or that it could
not confirm it. In the second case look at the calendar before you ask again.
The bot cannot move or delete events yet, nor add all-day or repeating ones. It
shows the events of a day only in the [morning brief](#morning-brief).

### Email

The bot can tell you which unread email came to your Gmail inbox in the last 24
hours. It uses the same Google sign-in as the calendar. If you signed in before
email was added, sign in once more, as
[credentials.md](docs/operations/credentials.md#connect-google-calendar-and-email)
describes.

Ask "do I have new email?" in a private chat. In a group the bot refuses, also to
you. It lists the newest ten with subject and sender and counts the rest. It never
asks for the text of a mail, and it cannot send, change, or delete any. No model
reads the subjects or senders. Addresses of web pages and commands in them cannot
be tapped.

It is always your email. Somebody with the `email` permission can ask in their own
private chat and sees the subjects of your mail.

### Morning brief

Every morning at 07:30 the bot writes to you, the owner, in your private chat and
nowhere else. The brief has three parts:

- **Calendar**: the events of the day in your main calendar.
- **Email**: unread mail in the inbox since the last brief.
- **Plans**: what you yourself wrote or said in the private chat in the last seven days
  about this day, and the reminders due today. The model of the chat picks the
  messages; the text shown is always taken from the message itself.

For the plans, the model gets the newest 40 of those messages at most, each cut to
300 characters, with the day it was written. These are your texts and the
transcripts of your voice messages and audio files. Forwarded messages, an imported
history, messages of anybody else, questions and requests to the bot, documents, notes
added in the terminal, indexed files, and other chats are not read for the brief. If
your private chat uses a subscription model, these messages go to its provider once every morning, without a question from you, and this uses a
little of the subscription. The bot says so when you choose such a model there, and when
it starts. With the local model they stay on this machine. The
calendar, email, and reminders never go to a model for the brief.

It needs `TELEGRAM_OWNER_ID`, and you must have written to the bot once, because a
bot cannot start a chat. If the calendar, email, or the model fails, the brief
comes anyway and says what could not be read.

Write "send the brief at 06:45" in the private chat to change the time, or ask
"when does the brief come?". The time is in the zone of `PAIOS_TIME_ZONE`. It
cannot be turned off yet.

If the assistant was not running at that time, the brief comes once when it
starts later on the same day. Briefs of earlier days are not made up for. At the
very first start, the first brief is the next one due.

### Reminders

You may set reminders. Everyone else needs the `reminders` permission, which
nobody has at first. Ask in your own words, in English or Ukrainian; in a group,
mention the bot:

- "remind us at 18:00 to book the hotel", "remind me in 20 minutes to call"
- "what reminders do we have?"
- "cancel the hotel reminder", or name it by its time

The bot confirms with the date, the time, and the zone. Check them: a model read
your words. When the time comes, it writes in the same chat, and in the same
topic. A chat sees only its own reminders, and so does each topic of a group.

If the day or the time is missing, unclear, or has passed, the bot asks and sets
nothing. "At 18:00" after 18:00 does not become tomorrow. Send the whole request
again with the missing part; the bot does not connect a short answer to it.
A reminder comes once; "every day" and "every week" are not possible yet.

Removing the bot from a group cancels the reminders of that group.

### Reports

Ask in your own words, such as "make a report on the Lyon trip". The bot sends one
HTML file, made from the memory of that chat only. It opens in any browser without a
network connection, and it loads nothing. A chart comes as an image instead.

| Say | You get |
| --- | --- |
| "a report on …" | Parts one below the other, open as far as two phone screens go |
| "… as a timeline" | The same, in order of date |
| "… as slides" | Slides to swipe sideways |
| "… as an overview", "… as a tree" | Folded parts; tap one for its details |
| "a report on everything we discussed" | A report on the newest messages |
| "chart our food spending" | A bar chart as an image |
| "a line chart of her weight" | A line chart as an image |

- **Sources.** Each part names its sources, and the list at the end quotes the
  messages with author and date. A model writes the parts, so check what matters
  against the quotation.
- **Limits.** A report has up to 8 parts and is made from about 8,000 characters of
  messages. Messages are read whole: one that does not fit is left out, and the reply
  says how many were. If nothing fits, there is no report.
- **Charts.** A chart shows one row of 2 to 12 numbers that stand in the chat. A
  number that is not in the messages a point names is left out, and the reply says
  so. The bot adds numbers up, but does not convert currencies or units. The sources
  are in the reply, not in the image. A model decides which number belongs to which
  label, so compare the chart with them. Emoji are left out of the image, and Chinese
  or Japanese letters show as empty boxes.
- **The file is a copy.** Whoever gets it can read and forward it. Deleting something
  from the chat's memory does not change files already sent.
- **Permission.** Everyone has `reports` at the start. It also needs `ask`. "forbid
  reports for <alias>" takes it away.

### Web search

Web search is off until you set `PAIOS_WEB_SEARCH=claude-subscription` in
`.local/secrets.env` and restart the bot. It uses your Claude Code sign-in and
the model in `PAIOS_CLAUDE_MODEL`, also when the chat itself runs on the local
model. Codex cannot be chosen, because it does not report the addresses of the
pages it finds.

Ask for it in your own words, such as "find flights to Lyon on the internet". The
reply lists what it took from the chat under "Sources" and the pages under "From
the web", each with its link. When the answer names no page, the bot lists what
the search found and says so.

- **What leaves this machine.** The search gets the words of that one message and
  nothing the bot remembers. "Find flights for our date" therefore searches
  without the date; name it to search for it. If the chat runs on a subscription,
  its model also gets the stored messages needed for the answer, as always.
- **Links.** A link in the list comes from the search itself. The bot removes any
  other link from the text, because a web page can make a model write one. A page
  can still be wrong or dishonest, so check it before you pay or sign in.
- **Usage.** A search counts towards your Claude subscription. The stop described
  under "Paid credits" below covers it too.
- **Permission.** Everyone has `web search` at the start. "forbid web search for
  wife" takes it away. A person without `ask` can search, but gets nothing that
  the chat remembers.

### Choose the model

| Name | Runs | Needs |
| --- | --- | --- |
| `local` (default) | on this machine | Ollama and its model |
| `claude-subscription` | at Anthropic | Claude Code, signed in |
| `codex-subscription` | at OpenAI | Codex, signed in |

`PAIOS_MAIN_MODEL` sets the model of your private chat. Restart the bot after a
change; the memory stays as it is. Every other chat uses the local model until
you choose another one for it.

After a change of the model, the bot starts the conversation afresh: what was said
last does not go to the new model. The memory of the chat stays.

- `/model` shows which model serves the chat. Everyone can send it.
- `/model claude-subscription`, `/model codex-subscription`, or `/model local`
  changes it for this chat, at once. Only the owner can. In a group, add the
  bot's name: `/model@your_bot local`.

**With a subscription, text leaves this machine.** Each message addressed to the
bot in that chat goes to the provider, together with the stored messages that
the answer needs. In your private chat these can be terminal notes and indexed
files. A message that the bot only stores goes to no model at that time. Later it
can go to one in three ways: when an answer, a summary, or a report needs it; for
the [morning brief](#morning-brief), if it is in your private chat; and to the
local model only, for [what it learns about you](#what-it-learns-about-you). If the
local model is down, the bot says so and does not turn to a subscription.

**Paid credits.** PAIOS uses what your subscription includes. If extra usage is
turned on in your account, the provider goes on into paid credits without
asking. Turning extra usage off in the account settings is the only sure
protection.

- With Claude Code, PAIOS stops at 90 % of a usage window until that window
  resets, and stops until a restart once an answer reports paid credits. It
  learns the usage only from its own answers, so the first question after a
  start is not covered.
- Codex does not report its usage to PAIOS, so there is no such stop.

When the limit is reached, the bot says so and tells when it resets, or that
this is unknown. Your message is stored.

Neither program gets a file or your settings. Neither gets a tool either, except
that Claude Code gets its web search tool for a [web search](#web-search). Codex
cannot turn all its tools off, and which ones it offers depends on its version and the model. PAIOS
therefore checks each version once on this machine, without calling OpenAI, and
does not use Codex if it offers more than its two harmless tools. That is so for
`gpt-5.6-sol`; the default `gpt-5.5` passes. `PAIOS_CLAUDE_MODEL` and
`PAIOS_CODEX_MODEL` select other models.

After an update of either program, `npm run test:model-integration` repeats
these checks with the installed programs. It uses no sign-in and calls no
provider.

### Answers and their sources

An answer ends with a numbered list of the messages it comes from, oldest
first: who wrote it, on which day, and in which chat. Send the `/show` command
below a source to read it in full. If the search finds nothing on the question,
the bot says so.

The bot reads up to five matching messages or documents, whole, and up to 10,000
characters in all; for a [web search](#web-search), what the web says counts too. What
does not fit is left out, and the reply says how many. If nothing fits, the bot does not
answer but lists what it found, so that you can read it with `/show`.

The list says "the answer names none" when the model did not say what it used.
It then shows what the search found, so check those messages yourself. An
answer too long for one Telegram message comes in several.

### Summaries

Ask for a period: `summarize today`, `summarize yesterday`, `summarize this
week`, or `summarize last week`. Ukrainian works too: `підсумуй сьогодні` or
`зроби підсумок за вчора`. A week starts on Monday. In a group, mention the bot
in the request. Questions and commands to the bot are left out.

`/summarize <id>` summarizes one record, `summarize this` the last one you sent or
looked at, and `summarize my recent notes` the newest five. If you name a topic,
as in "summarize our hotel options", the bot answers it like a question. If it finds
nothing on that, as with "summarize this chat", it asks you to name a period or a record.
In `/assist` mode it summarizes the conversation you just had with it instead.

One summary reads up to 10,000 characters. If there is more, the bot summarizes the
newest messages that fit and says how many it left out. A single record that is
longer is not summarized, and the bot says so. The list of sources shows ten
messages and the number of the others.

### What a chat can read

Each chat has its own memory. Questions, `/show`, summaries, lists, and buttons
reach only what was captured in the same chat, or in the same topic of a forum
group. A record from another chat is reported as not found.

Notes added in the terminal and indexed files belong to no chat. Only your
private chat with the bot can read them, and only when `TELEGRAM_OWNER_ID` is
set. `./paios telegram doctor` shows whether it is.

The same words sent in two messages are kept as two records. A message that
Telegram delivers twice is kept once.

### What it learns about you

The bot keeps a short list of preferences for you, the owner, and for each
person in `TELEGRAM_TRUSTED_PEOPLE`, such as "avoids window seats". It learns
them by itself from what these people write, about ten minutes after a message.
About anybody else it learns nothing; their messages stay ordinary chat memory.
It does not learn from forwarded messages, from documents, or from an imported history.

- "what do you know about my preferences?", "що ти знаєш про мої вподобання?"
  shows your own list, with the message each entry comes from. Nobody can ask
  for the list of another person.
- "forget that I avoid window seats" removes an entry. The bot does not learn
  from that message again.

If you edit a message, the bot reads it again and replaces what it learned from
it. A list holds up to 1500 characters. When it is full, repeated or outdated
entries go first, and then the oldest.

**Where it is used.** Answers use the lists only in a chat where everyone is
trusted at that moment: the bot counts the members each time. One guest, another
bot, or an administrator who hides their name switches this off for the whole
chat. So does a count that Telegram does not give. What you write in your private
chat is used and shown only there.

**Which model.** Learning always uses the local model, whatever model serves the
chat. Without Ollama nothing is learned until it is back. A chat that uses a
subscription gets only the preferences learned in that same chat, so nothing
from another chat goes to the provider.

### When something is down

The bot makes a message safe before it tells Telegram that it has it, and only
then works on the answer. You do not have to send anything again:

- **The bot is stopped, or the machine crashes.** Unanswered requests are
  answered at the next start. The bot starts by itself at your next login if you
  [switched that on](#start-with-the-machine). Telegram keeps new messages for up to 24 hours,
  so do not leave the bot off longer. After a crash, one part of a reply may
  arrive twice.
- **A reminder comes due while the bot is off.** It is sent at the next start
  and says when it was due. After a crash, a reminder may arrive twice.
- **The connection is lost.** The bot tries again, at most a minute apart.
- **The store is locked or the disk refuses writes.** Messages wait as files in
  `telegram/spool` in the data directory and are stored, in order, once the
  store is back. If that folder cannot be written either, the message stays
  with Telegram.
- **A file cannot be downloaded.** The bot tries again. If you sent the file to the
  bot itself, it tells you after ten minutes that it could not store it. For a file
  that nobody asked about, it gives up after a day. Either way it keeps the caption.
- **Voice messages came before transcription was set up.** They are turned into text
  after the next start with it.

`./paios assistant status` names the part that does not work:

| Line | What to do |
| --- | --- |
| `assistant: not running` | Start it. If it ended without being stopped, look into the log first. |
| `assistant: not responding since ...` | It hangs. Run `stop`; if that takes too long, run it again. |
| `bot: not connected` | Check the network. The bot tries again by itself. |
| `knowledge store: not open` | Another program locks the store, or the disk is full. |
| `local model service: unreachable` | Run `ollama serve`. |
| `local model ...: not pulled` | Run `ollama pull` with that name. |

The command exits with 0 only when all is well.

`./paios assistant stop` lets the bot finish what it is working on, which can take
some minutes. Run it again to end the bot at once; the rest is done at the next
start. `./paios assistant serve` runs the bot in the terminal instead, where
Ctrl+C does the same as `stop`. Only one bot runs per data directory. If you
switched `autostart` on but started the bot by hand, the login service may start it
again within a minute after a `stop`; run `stop` once more.

The log is `run/assistant.log` in the data directory. When it is larger than 5 MB,
the next start moves it to `assistant.log.old`. It has one line of JSON per event,
with ids and outcomes and never the text of a message:

| Outcome | Meaning |
| --- | --- |
| `queued` | The message is in the spool; `reason` says why. |
| `waiting` | The answer, the file, or leaving a chat will be tried again. |
| `undeliverable` | Telegram refused the reply for good, or a reminder for a day. |
| `failed` | A file could not be read, transcribed, or fetched within a day. |
| `error` | The model or something else failed; `reason` says what. For `poll`, the bot tries again. |

A message that cannot be stored for another reason is set aside in the spool
folder as a file ending in `.aside`, so that it does not block the others. After
the cause is fixed, change the ending to `.json` to have it tried again.

### Back up before the first start of this version

This version changes the format of the knowledge store. The first `./paios
knowledge` or `./paios assistant start` command converts it. An older PAIOS
version cannot open a converted store. The `knowledge backup` command of this
version converts the store too, so stop the assistant and copy the whole data
directory first:

```bash
mkdir -p "$HOME/backups"
cp -R .local/paios/knowledge "$HOME/backups/paios-knowledge-before-v5"
```

Use your own path if `PAIOS_DATA_ROOT` is set. If the conversion fails, the
store stays as it was.

## Back Up and Restore Local Knowledge

Create a portable backup package outside the active knowledge data root:

```bash
./paios knowledge backup "$HOME/backups/paios-knowledge-2026-06-23"
```

Use `--data-root` or `PAIOS_DATA_ROOT` when backing up a non-default data root.
The destination must not already exist. PAIOS builds the package in a private
sibling staging directory and publishes it atomically. The package contains a
consistent SQLite snapshot, every managed source file, and `manifest.json`
with each file's byte length and SHA-256 checksum. Transcripts and processing
metadata are included in the SQLite snapshot. Indexed external files are not
copied because their original paths remain authoritative.

Telegram messages that could not be stored yet are not in the package. The
command then says how many there are and where. Start the assistant so that it
stores them, and make a new backup.

Restore into an explicitly selected empty data root:

```bash
mkdir "$HOME/.local/share/paios-restored"
./paios knowledge restore \
  "$HOME/backups/paios-knowledge-2026-06-23" \
  --data-root "$HOME/.local/share/paios-restored"
```

Restore validates the manifest, rejects missing, extra, modified, or unsafe
package paths before copying files, opens the restored database, and rebuilds
the derived search index. It never merges into an existing data root. If
activation fails, the partially restored destination is removed.

After a restore, point `PAIOS_DATA_ROOT` at the restored directory and verify a
known record and query:

```bash
export PAIOS_DATA_ROOT="$HOME/.local/share/paios-restored"
./paios knowledge show RECORD_ID
./paios knowledge search '"known phrase"'
```

Keep backup packages on storage appropriate for personal data. Phase 1 does not
encrypt backups or manage retention. A checksum failure means the package is
damaged or modified; retain the empty destination, select another backup, and
run restore again. If only search behavior is incorrect while records remain
readable, run `./paios knowledge rebuild`.

## Use an Isolated Data Directory

Use `--data-root` to try knowledge commands without touching the default local
data:

```bash
data_root=$(mktemp -d)
output=$(printf '%s\n' "Disposable example" |
  ./paios knowledge add-note --data-root "$data_root")
record_id=$(printf '%s\n' "$output" | sed -n 's/^Captured note //p')
./paios knowledge show "$record_id" --data-root "$data_root"
rm -rf "$data_root"
```

For repeated commands, set `PAIOS_DATA_ROOT`:

```bash
export PAIOS_DATA_ROOT="$HOME/.local/share/paios/knowledge"
printf '%s\n' "Persistent local note" | ./paios knowledge add-note
```

Precedence is `--data-root`, then `PAIOS_DATA_ROOT`, then the default
`.local/paios/knowledge/`.

## Run Project Verification

Before committing implementation or documentation changes:

```bash
npm run lint
npm run typecheck
npm test
npm run test:audio-integration  # optional; requires the configuration above
npm run test:model-integration  # optional; requires claude and codex
npm run benchmark:audio         # optional; requires explicit opt-in
npm run build
python3 -m unittest discover -s tests -v
python3 scripts/validate_repository.py .
git diff --check
```
