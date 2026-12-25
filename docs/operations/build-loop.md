# Unattended Build Loop

`scripts/build-loop.sh` builds the Telegram family assistant without the
owner watching. It is a script, not a long conversation: each round starts
one fresh Claude Code session that builds one chunk and exits, so no session
grows large enough to degrade or compact.

Goal and definition of done: `docs/requirements/telegram-assistant-goal.md`.
Per-round instructions: `scripts/build-loop-prompt.md`.

## How It Works

1. The loop switches to the branch `build/telegram-assistant`. It never
   pushes.
2. Each round runs `claude -p` with the per-round instructions. The session
   reads the goal, the research, and the plan from the repository, builds
   the next chunk, updates the plan, commits, and ends.
3. After each round the loop itself runs lint, type checks, story lint, the
   tests, repository validation, and a whitespace check.
4. The loop ends successfully only when those checks pass and no scenario in
   `tests/assistant/` is still tagged `@wip`. A session saying it
   is done does not count.

A scenario that is not built yet carries `@wip` and is bound to a placeholder
test that fails. Removing the tag without a real passing test turns the suite
red.

## Guards

| Guard | Default | Setting |
| --- | --- | --- |
| Rounds | 40 | `BUILD_LOOP_MAX_ROUNDS` |
| Total time | 20 hours | `BUILD_LOOP_MAX_HOURS` |
| Rounds in a row without progress | 3 | `BUILD_LOOP_STALL_ROUNDS` |
| One round | 90 minutes | `BUILD_LOOP_ROUND_MINUTES` |
| Usage ceiling | 0.80 of a window | `BUILD_LOOP_USAGE_CEILING` |
| Usage reading interval | 5 minutes | `BUILD_LOOP_PROBE_MINUTES` |
| Wait when no reset time is known | 15 minutes | `BUILD_LOOP_LIMIT_WAIT_MIN` |
| Auto-compaction safety net | 180,000 tokens | `CLAUDE_CODE_AUTO_COMPACT_WINDOW` |

Progress means a new commit or fewer scenarios marked not built.

The usage ceiling must be a number above 0 and at most 1, written with a
point: `0.80`, not `80%`, `80`, or `0,80`. The loop refuses to start with any
other value, because a ceiling it cannot compare would never stop a session.

However the loop ends, by a guard, an error, Ctrl-C, or a closed terminal, it
first ends the running session. A session that does not end within ten seconds
is killed.

## Usage Limits and Credits

Hard rule from the owner: the build spends the subscription's included usage
only, never paid usage credits. Claude Code has no switch that refuses
credits, and with credits enabled on the account a session that reaches a
limit keeps working on credits. So the loop never lets a session reach a
limit:

- **Ceiling.** Claude Code reports how full each usage window is (five-hour
  and weekly). Before every round, every five minutes during a round, and on
  every report a session emits, the loop reads those figures. When a window
  is 80 percent full (`BUILD_LOOP_USAGE_CEILING`) the session is ended, its
  half-written work is stashed, and the loop waits until two minutes after
  that window resets.
- **Never blind.** If usage cannot be read, the loop does not run.
- **Credit tripwire.** If any response is ever marked as served from
  credits, or a credit message appears, the loop ends the session, writes
  the STOP file, and exits with status 3. It will not run again until the
  owner removes the file.
- **Subscription sign-in only.** API keys and cloud-provider switches are
  removed from the environment, and the loop refuses to start unless Claude
  Code is signed in with a Claude subscription.
- **No credit-billed features.** Fast mode, the 1M context window, and the
  advisor tool are disabled, and Fable-class models are refused.

The readings are small requests on the smallest model. The only complete
guarantee is still the account setting: turning usage credits off for the
account makes spending them impossible whatever a script does.

Tested against a stand-in for Claude Code, not yet against a real limit.

## When the Build Needs the Owner

A session never asks questions. When a chunk needs a credential, a sign-in,
money, or a change to an approved story, the session marks the chunk blocked,
writes the exact steps to `.local/build-loop/BLOCKED.md`, and moves on. When
only blocked chunks remain, the loop stops after three rounds without
progress and points to that file.

## Before the First Run

1. The Claude Code command-line tool is installed and signed in (`claude`).
2. `.local/secrets.env` exists. The loop only checks that it is there;
   sessions are forbidden to read it.
3. The working tree is committed. The loop refuses to start on a dirty tree.

Nothing else is needed. The build tests against fakes, so Telegram chats,
user ids, Ollama, and Google sign-in can all wait until live testing.

Check readiness without running anything:

```bash
scripts/build-loop.sh --check
```

It makes the same checks as a real run: tools and files, model, usage ceiling,
sign-in, no other loop running, a clean working tree. It also looks for a STOP
file. It prints "Ready to run." and exits with status 0 only when a run would
start; otherwise it lists what to fix and exits with status 2. It starts no
session and sends no model request.

## Run, Watch, Stop

Start it in a terminal and keep the laptop awake and plugged in:

```bash
caffeinate -i scripts/build-loop.sh
```

Watch progress from another terminal:

```bash
tail -f .local/build-loop/loop.log
```

Stop cleanly at any time:

```bash
touch .local/build-loop/STOP
```

Remove that file before the next run. Each round's output and check results
are in `.local/build-loop/`.

## What the Build May and May Not Do

- It installs no system software, runtimes, or models. An npm development
  dependency may be added when a chunk needs it, recorded in the plan.
- It never starts the live bot and never calls real Telegram, calendar,
  email, or model services.
- It never pushes. A local `pre-push` hook in `.git/hooks/` also refuses
  pushes from this checkout unless `PAIOS_ALLOW_PUSH=1` is set.
- Sessions run in auto permission mode with the safety classifier on.

## After the Loop Ends

- Exit status 0: every check passes and nothing is marked not built. Do the
  owner steps in the goal document, run the live checks the plan lists as
  owed, then review and merge the branch.
- Exit status 1: a guard stopped it: the hour limit, the round limit, rounds
  without progress, or leftovers that could not be stashed. Read the last lines of
  `.local/build-loop/loop.log`, `docs/plans/telegram-assistant-build.md`, and
  `BLOCKED.md`. Starting the loop again continues from the plan.
- Exit status 2: not ready. The message names what to fix. The loop also ends
  this way when the subscription sign-in is lost between rounds.
- Exit status 3: a request was served from paid usage credits. The session was
  ended and a STOP file written. Check the account before removing the file.
- Exit status 4: stopped by the STOP file. Remove it to run again.
- Exit status 129, 130, or 143: the terminal was closed, Ctrl-C was pressed,
  or the loop was terminated.

Leftovers from interrupted rounds are kept in `git stash list`.

## Limits of This Setup

- Tests prove behavior against local services and stand-ins. The real bot,
  real calendar and email, and the morning schedule need the live acceptance
  run.
- The loop cannot tell a real passing test from a dishonest one. The
  per-round rules forbid weakening tests, and the branch is reviewed before
  merge.
- This laptop is an Intel Mac with 16 GB of memory and has no Ollama. The
  local model will be slow here; the machine that hosts the bot is the
  owner's choice.
