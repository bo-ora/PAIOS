# Development Environment

Status: Active  
Last verified: 2026-06-22

This is the authoritative inventory of machine-level tools needed to develop
and operate PAIOS. `./lde.sh` checks the inventory but deliberately does not
install packages or change machine configuration.

## Current Required Tools

| Tool | Minimum or expectation | Purpose | Reproducible project input |
| --- | --- | --- | --- |
| POSIX shell | `/bin/sh` | Run `lde.sh` and the `./paios` wrapper | `lde.sh`, `paios` |
| Git | Any maintained release | Source control and status collection | Repository history and configuration |
| Node.js | 24 or newer | TypeScript build and CLI runtime with `node:sqlite` | `package.json` engine |
| npm | Bundled with supported Node | Install pinned runtime and development dependencies | `package-lock.json` |
| Python | 3.9 or newer | Repository validation and Codex capture utilities | Standard-library scripts under `scripts/` |
| Git identity | `user.name` and `user.email` | Local commits | User-level Git configuration |

Provision a fresh macOS machine in one step, once nvm is installed:

```bash
scripts/bootstrap.sh
```

This installs the host tools declared in `Brewfile` (via Homebrew), installs the
pinned Node major from `.nvmrc` through nvm, runs `npm ci` and `npm run build`,
and finishes by running `./lde.sh`. It is idempotent; `scripts/bootstrap.sh
--check` verifies without installing.

On an already-provisioned machine, the manual equivalent is:

```bash
./lde.sh
npm ci
npm run build
```

`npm ci` is the reproducible project bootstrap after machine prerequisites
exist. `scripts/bootstrap.sh` installs those prerequisites; `./lde.sh` only
checks them and never mutates the machine.

## Installed but Not Available in the Current Shell

Docker Desktop was installed on 2026-06-22, but the `docker` command was not
found in the shell used for verification. On macOS:

1. Start Docker Desktop and wait until the engine is running.
2. Open a new terminal.
3. Run `./lde.sh` again.
4. If the CLI is still absent, ensure Docker Desktop's CLI tools are installed
   or `/Applications/Docker.app/Contents/Resources/bin` is on `PATH`.

Docker is not required for the currently implemented status and note-capture
commands, so this does not block Phase 1 text work.

Docker Desktop's MCP Toolkit and Catalog are optional integration surfaces.
Do not make them runtime dependencies until a concrete PAIOS workflow and
security boundary are approved.

## Phase-Specific Tools

| Tool | Needed when | Current state | Notes |
| --- | --- | --- | --- |
| Docker Engine and Compose v2 | First containerized service or `compose.yaml` | Planned; Desktop installed locally, CLI not detected | Validate with `docker info` and `docker compose version` |
| FFmpeg | Voice messages and audio files | In `Brewfile` | Converts WAV, MP3, M4A, and Telegram OGG/Opus to canonical WAV |
| `whisper-cli` from `whisper.cpp` | Local transcription | In `Brewfile` | Requires an explicitly selected local model |
| Whisper GGML model | Local transcription | Step 3 of the setup in `HOW_TO_USE.md` | Never download implicitly during capture |
| Ollama | Local answers | In `Brewfile` | Local LLM runtime; the default model is `llama3.1:8b` (ADR-0006), pulled with `ollama pull` |
| Local answer model (Ollama) | Local answers | Pull `llama3.1:8b` | Never download implicitly; override with `PAIOS_SYNTHESIS_MODEL` |
| Codex CLI | AI-assisted repository workflow | Installed locally; optional for runtime | Raw session events remain under ignored `.local/` |
| Docker MCP Toolkit/Catalog | Future connector experiments | Desktop capability installed locally | Not a PAIOS runtime dependency |

Phase-specific tools become required only when their implementation slice
starts. Record exact installation, versions, licensing, disk, and memory
implications before promoting them to current requirements.

Diagnose the Phase 1 audio toolchain without changing the machine:

```bash
./paios knowledge doctor
```

The executable defaults are `ffmpeg` and `whisper-cli` on `PATH`. Configure
explicit paths with `PAIOS_FFMPEG_PATH` and `PAIOS_WHISPER_CLI_PATH`. Configure
the required local GGML model with `PAIOS_WHISPER_MODEL_PATH`; no model is
selected or downloaded implicitly. Relative configured paths resolve from the
repository root. Diagnostics report versions and model checksum metadata while
redacting configured absolute paths.

### Phase 2 Telegram assistant

The bot reaches Telegram by long-polling (no public endpoint) and synthesises
answers with a local Ollama model unless the owner chooses a subscription model
for a chat (ADR-0005, ADR-0006, ADR-0009). With the local model no stored content
goes to a model provider. With a subscription, the provider gets the messages
addressed to the bot in that chat and the stored text needed to answer them. If it
serves the owner's private chat, it also gets, once every morning for the brief, up
to 40 messages of the last seven days that the owner wrote or said in that chat: texts
and transcripts, without forwarded or imported messages, messages of anybody else,
requests, documents, terminal notes, or indexed files. A web search, when it
is turned on, sends the words of the person who asks for it. `HOW_TO_USE.md`, "Set up a new machine", has the setup in
order, from a clean machine to a running bot. The commands afterwards:

```bash
./paios telegram doctor              # reads the token, never prints it
./paios assistant start              # runs the same checks, then the bot
./paios assistant status
./paios assistant stop
./paios assistant autostart on       # `autostart off` removes the file
```

These commands read `.local/secrets.env` themselves. The `knowledge` commands do
not: if `PAIOS_DATA_ROOT` or an audio tool is set there, load the file for them
with `set -a; . ./.local/secrets.env; set +a`.

`telegram doctor` reports the token, allowlist size, owner, time zone, Ollama
reachability, whether the configured model is pulled, the knowledge store, the
command line tool of a chosen subscription, voice messages, and charts. It exits
non-zero until everything needed is ready; of the owner and the allowlist, one is
enough, and voice messages and charts are not needed. `assistant serve`, also
known as `telegram serve`, runs the assistant in the terminal. How
the bot behaves in groups, what its log lines mean, and what happens when a
component is down are described in `HOW_TO_USE.md`.
Override the runtime with `OLLAMA_HOST` and the model with
`PAIOS_SYNTHESIS_MODEL`, and the time zone with `PAIOS_TIME_ZONE`. The long-poll cursor and all captured knowledge live
under the data root (`PAIOS_DATA_ROOT`, default `.local/paios/knowledge`).

## Configuration That Must Remain Local

- Git user name and email.
- Codex authentication and configuration.
- Docker Desktop preferences and credentials.
- Whisper models.
- Local `PAIOS_FFMPEG_PATH`, `PAIOS_WHISPER_CLI_PATH`, and
  `PAIOS_WHISPER_MODEL_PATH` values when machine-specific paths are needed.
- Secrets and populated `.env` files. All real secret values live in the single
  store `.local/secrets.env`; the committed template is `.env.example`. The
  authoritative, value-free inventory of every credential (name, format, where
  stored, how to obtain) is [credentials.md](credentials.md).
- Telegram bot token, chat allowlist, and owner id (Phases 2 and 9) — in `.local/secrets.env`.
- Personal knowledge content under `.local/` or another configured data root.

Commit safe templates and version constraints, never credentials or personal
runtime data.

## Automation Path

Use this progression:

1. Keep `lde.sh` as the fast, read-only prerequisite and configuration check.
2. Pin project dependencies through lockfiles and container manifests.
3. Add `compose.yaml` when the first service actually needs containers.
4. `scripts/bootstrap.sh` + `Brewfile` + `.nvmrc` provide the installing
   bootstrap for macOS, keeping the tool inventory declarative and reproducible.
   See [ADR 0004](../architecture/decisions/0004-multi-harness-and-bootstrap.md).
5. Keep installation actions explicit and confined to `scripts/bootstrap.sh`;
   never make `lde.sh` silently mutate a developer machine.

The declarative `Brewfile` and `.nvmrc` can later be lifted into Ansible, Dev
Containers, Nix, or another reproducible environment definition without changing
the inventory.
