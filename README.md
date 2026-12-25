# PAIOS

![PAIOS — Personal AI Operating System](docs/assets/paios-hero.png)

PAIOS is a local-first, AI-native personal operating system designed to plan,
remember, research, execute, and improve over time while keeping persistent data
under the user’s control.

The project begins with an automated software-development workflow and will
expand incrementally into knowledge management, health intelligence, durable
agent orchestration, and additional personal workflows.

## Project Status

PAIOS is a private assistant in Telegram. It remembers each chat apart, answers with
sources, keeps reminders and a morning brief, and makes compact reports, by default with
a model on your own machine. To run it, follow
[Set up a new machine](HOW_TO_USE.md#set-up-a-new-machine). Phases 0 to 3 are completed;
Phase 9, the family assistant, waits for its live checks.

- [Roadmap and current phase](docs/ROADMAP.md)
- [Interactive roadmap](docs/roadmap.html): open it in a browser
- [Technical debt register](docs/TECH_DEBT.md)
- [Initial vision and requirements](docs/requirements/INITIAL.md)
- [Approved Phase 0 requirements](docs/requirements/phase-0-development-operating-system.md)
- [Codex operating model](docs/architecture/codex-operating-model.md)
- [Project knowledge guide](docs/README.md)
- [Implemented usage scenarios](HOW_TO_USE.md)
- [Development environment requirements](docs/operations/development-environment.md)
- [Codex workflow commands](docs/operations/codex-workflow.md)
- [Contributor guidelines](AGENTS.md)

## Core Principles

- Local-first ownership and portability
- Modular, replaceable providers and runtimes
- Durable, resumable workflows
- Human approval at consequential decision points
- Infrastructure, configuration, prompts, and documentation as code
- Incremental phases that each deliver standalone user value

## Project Status CLI

Node.js 24 or newer and npm are required. Install the pinned development
tooling and build the generated, untracked `dist/` output:

```bash
./lde.sh
npm ci
npm run lint
npm run typecheck
npm test
npm run build
```

Read the current repository state in human or JSON form:

```bash
./paios status
./paios status --json
```

The command is read-only and works offline. It
derives status directly from Git and repository Markdown.

## Local Knowledge CLI

Capture a note from stdin and inspect its durable record:

```bash
printf '%s\n' "Content" | ./paios knowledge add-note --title "Optional title"
./paios knowledge show RECORD_ID
```

The default ignored data root is `.local/paios/knowledge/`. Override it with
`--data-root PATH` or `PAIOS_DATA_ROOT`. Note source bytes are stored separately
from transactional SQLite metadata and rebuildable FTS5 search state.

Markdown/text import, repository indexing, deterministic inbox processing,
search, and rebuild are implemented. `knowledge add-audio` and inbox processing
preserve content-validated audio and provider-neutral media metadata, then use
configured local FFmpeg and `whisper-cli` adapters to create searchable
transcripts with durable attempt metadata. `knowledge doctor` validates the
executables and local GGML model without exposing configured absolute paths.
The normal suite uses deterministic process fixtures; an explicitly opt-in
real-tool harness covers WAV, MP3, M4A, and Telegram-compatible OGG/Opus.

See [HOW_TO_USE.md](HOW_TO_USE.md) for short, verified scenarios and expected
behavior.

## Validate the Repository

```bash
npm run typecheck
npm run lint
npm test
npm run build
python3 -m unittest discover -s tests -v
python3 scripts/validate_repository.py .
git diff --check
```

Run a measured read-only Codex task while keeping raw events outside Git:

```bash
python3 scripts/capture_codex_session.py \
  "architecture research" \
  "Compare persistence options for the first durable workflow milestone."
```
