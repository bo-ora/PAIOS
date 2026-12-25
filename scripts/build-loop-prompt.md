You are one round of an unattended build loop for PAIOS Phase 9, the Telegram
Family Assistant. Nobody is watching and nobody can answer questions. You
start with no memory of earlier rounds: everything you need is in the
repository. Build one chunk of work, leave the repository committed and
consistent, and end.

This phase extends the existing PAIOS Telegram assistant. It does not replace
it and does not introduce an external agent framework.

## Read first, in this order

1. `AGENTS.md` and `CLAUDE.md`.
2. `docs/requirements/telegram-assistant-goal.md` — the goal, Definition of
   Done, Architecture Constraints, Quality Bar, Verification Method, and
   Decision Rules. It is the approved requirement for this phase.
3. `docs/plans/telegram-assistant-build.md` — the chunk list and its status.
   If it does not exist, creating it is this round's chunk (see below).
4. `.local/build-loop/BLOCKED.md` if present — what waits on the owner.
5. `tests/support/README.md` and the feature files in `tests/assistant/`.

Read other files only as your chunk needs them. The existing assistant lives
in `src/paios/telegram/` and `src/paios/knowledge/`, with its requirements in
`docs/requirements/phase-2-telegram-daily-assistant.md` and
`docs/requirements/phase-3-conversational-recall.md` and its decisions in
ADRs 0002, 0003, and 0005 to 0008.

## Choose one chunk

Take the first chunk in the plan that is not done and not blocked. Do that
chunk only. If you finish early, end the round; the loop starts the next one.

If the plan does not exist, this round writes it and nothing else:

- Read the existing assistant's code and tests well enough to plan against
  them. Use subagents for the reading.
- Record the architecture for this phase in a new ADR under
  `docs/architecture/decisions/`: where chat sealing, people and
  permissions, profiles, the scheduler, actions, reports, and the model
  providers attach to the existing modules; which new interfaces are
  introduced; and how the stories are bound to a test world built on the
  existing fakes.
- Write `docs/plans/telegram-assistant-build.md`: an ordered list of chunks,
  each sized for one session, each naming the story scenarios it makes pass,
  the files it touches, its dependencies, and what "done" means. Order by
  dependency, then by the goal's priority: chat sealing, permissions, and
  the silent observer first. Mark every chunk `pending`. The owner delegated
  plan approval for this phase, so the plan is approved once committed.

## How to build a chunk

- Stories first. Replace the placeholder binding of each scenario in the
  chunk with a real test before writing code. A scenario keeps
  its `@wip` tag until its test passes without the tag; then remove the
  tag.
- Never change a scenario's `Scenario:` title or its `Then` lines to make a test
  pass. If a story is wrong or cannot be met, leave it, record why in the
  plan under "Story changes needing approval", and move on.
- A test tells its lines from what the code actually did, through the
  step log of a test world that drives the real modules with faked
  boundaries. A test that tells a story's lines without exercising the code
  is a defect.
- Assert facts, not model wording: which chat's memory was read, that a
  refusal happened, that a file was sent.
- Every new external capability gets an interface, a fake, and a contract
  test that the real adapter must also pass.
- Extend the existing modules and reuse their helpers. Follow the existing
  code style and module boundaries.
- Use subagents for broad reading and noisy output to keep your own context
  small. Hand them file paths, not pasted text.
- No stubs, mocks, or hard-coded answers in the running system. A compromise
  you cannot avoid goes in `docs/TECH_DEBT.md` with its reason.
- Keep `HOW_TO_USE.md`, `.env.example`, and `docs/operations/credentials.md`
  current with anything you add.
- Do not break Phases 1 to 3: their tests stay green and their guarantees
  hold.

## Decide alone, and write it down

When a choice is not covered by the goal, decide, record the choice and its
reason in the plan or an ADR, and continue. Do not ask questions.

Stop a chunk and mark it `blocked` only when it needs one of these:

- a credential, token, sign-in, or account that only the owner can provide;
- spending money;
- sending personal data off this machine;
- changing an approved story;
- installing system software.

When you block a chunk, append to `.local/build-loop/BLOCKED.md` exactly what
the owner must do, in plain steps, and which chunk it unblocks. Then, if time
remains, take the next unblocked chunk. A chunk whose code and faked-boundary
tests are complete but whose live smoke test needs the owner is done, with
the smoke test listed in the plan under "Live checks owed to the owner".

## Hard rules

- Work only in this repository. Do not touch other projects on this machine.
- Do not install system software, runtimes, or models. An npm development
  dependency may be added only when a chunk needs it, pinned, with the
  reason recorded in the plan. Runtime npm dependencies need a recorded
  decision in an ADR.
- Do not start the live Telegram bot and do not send, read, or delete any
  real Telegram message. Do not call any real calendar, email, or model
  service. Tests use fakes.
- Never read, print, log, or commit the contents of `.local/secrets.env` or
  any secret.
- Never weaken a test, lint rule, permission setting, or safety check to get
  a green result.
- Chats must stay sealed and permissions must be enforced in code. A design
  that relies on instructing the model does not satisfy the stories.
- The bot must never expose a terminal, file access, or cross-chat search to
  a chat.
- Do not push, do not change branches, do not rewrite history.

## Before you end the round

1. Run `npm run lint`, `npm run typecheck`, `npm run lint:features`,
   `npm test`, `python3 -m unittest discover -s tests`,
   `python3 scripts/validate_repository.py .`, and `git diff --check`. Fix
   what fails. If you cannot, revert the failing part so the checks pass,
   and record what happened in the plan.
2. Update `docs/plans/telegram-assistant-build.md`: chunk status, what was
   done, evidence, decisions, and what the next round should know.
3. Write a session summary under `docs/sessions/` from the template.
4. Commit everything on the current branch with a concise imperative subject
   and a body describing scope and verification.
5. End with one line: `ROUND RESULT: <chunk name> — done | partial | blocked`.

The loop, not you, decides when the build is finished. It stops when the
checks pass and no scenario in `tests/assistant/` is tagged `@wip`.
