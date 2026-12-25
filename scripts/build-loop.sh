#!/usr/bin/env bash
# Unattended build loop for the Telegram family assistant.
#
# Each round starts one fresh Claude Code session that builds one chunk of
# work and exits. The loop, not the session, decides when the build is done:
# it stops only when the checks pass and no story scenario is still marked
# "@wip". See docs/operations/build-loop.md.
#
# The loop must never spend paid usage credits. It watches how full the
# subscription's usage windows are, ends a session before a window fills,
# waits for the reset, and stops for good if any request is ever served
# from credits.
#
# Usage:
#   scripts/build-loop.sh            run the loop
#   scripts/build-loop.sh --check    report readiness and progress, run nothing
#
# Exit status: 0 done, 1 a guard stopped it, 2 not ready, 3 stopped for
# credits, 4 stopped by the STOP file.
#
# Settings (environment variables, all optional):
#   BUILD_LOOP_MAX_ROUNDS      stop after this many rounds            (40)
#   BUILD_LOOP_MAX_HOURS       stop after this many hours             (20)
#   BUILD_LOOP_STALL_ROUNDS    stop after this many rounds in a row
#                              without progress                       (3)
#   BUILD_LOOP_ROUND_MINUTES   end a round that runs longer than this (90)
#   BUILD_LOOP_USAGE_CEILING   end a session and wait for the reset when
#                              a usage window is this full, 0 to 1    (0.80)
#   BUILD_LOOP_PROBE_MINUTES   minutes between usage readings during a
#                              round                                  (5)
#   BUILD_LOOP_LIMIT_WAIT_MIN  minutes to wait when a limit gives no
#                              reset time                             (15)
#   BUILD_LOOP_BRANCH          branch the build commits to
#                              (build/telegram-assistant)
#   BUILD_LOOP_CLAUDE          Claude Code command                    (claude)
#   BUILD_LOOP_MODEL           model for the sessions                 (opus)

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

MAX_ROUNDS="${BUILD_LOOP_MAX_ROUNDS:-40}"
MAX_HOURS="${BUILD_LOOP_MAX_HOURS:-20}"
STALL_ROUNDS="${BUILD_LOOP_STALL_ROUNDS:-3}"
ROUND_MINUTES="${BUILD_LOOP_ROUND_MINUTES:-90}"
# Set but empty is a mistake, not a request for the default: preflight refuses it.
USAGE_CEILING="${BUILD_LOOP_USAGE_CEILING-0.80}"
PROBE_MINUTES="${BUILD_LOOP_PROBE_MINUTES:-5}"
LIMIT_WAIT_MIN="${BUILD_LOOP_LIMIT_WAIT_MIN:-15}"
BRANCH="${BUILD_LOOP_BRANCH:-build/telegram-assistant}"
CLAUDE="${BUILD_LOOP_CLAUDE:-claude}"
MODEL="${BUILD_LOOP_MODEL:-opus}"

STATE_DIR="$ROOT/.local/build-loop"
LOG="$STATE_DIR/loop.log"
STOP_FILE="$STATE_DIR/STOP"
BLOCKED_FILE="$STATE_DIR/BLOCKED.md"
LOCK="$STATE_DIR/lock"
PROMPT_FILE="$ROOT/scripts/build-loop-prompt.md"
USAGE_TOOL="$ROOT/scripts/build-loop-usage.mjs"
STORY_DIR="$ROOT/tests/assistant"

# Subscription sign-in only. An API key or a cloud-provider switch would bill
# per token, so none may reach a session.
unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN CLAUDE_CODE_USE_BEDROCK CLAUDE_CODE_USE_VERTEX CLAUDE_CODE_USE_FOUNDRY
# Features that are billed to usage credits stay off.
export CLAUDE_CODE_DISABLE_FAST_MODE=1
export CLAUDE_CODE_DISABLE_1M_CONTEXT=1
export CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1
# Safety net only: a round should end long before its context grows this far.
export CLAUDE_CODE_AUTO_COMPACT_WINDOW="${CLAUDE_CODE_AUTO_COMPACT_WINDOW:-180000}"

say() {
    printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" | tee -a "$LOG"
}

# Counts come from the feature lint, which reads the files with the real
# parser. When the lint fails the counts are unknown: 9999 keeps the loop
# from ever calling that "done", and the round's checks report the cause.
feature_count() {
    local line value
    line="$(npm run --silent lint:features -- --counts "$STORY_DIR" 2>/dev/null | tail -1)"
    value="$(printf '%s' "$line" | sed -n "s/.*$1=\\([0-9][0-9]*\\).*/\\1/p")"
    echo "${value:-9999}"
}

# Scenarios still tagged "@wip" in the assistant feature files.
not_built_count() {
    feature_count wip
}

scenario_count() {
    feature_count scenarios
}

# Every feature file has a test beside it. Without this, deleting the tag
# from a feature nobody tests would look like progress.
unbound_stories() {
    local story
    for story in "$STORY_DIR"/*.feature; do
        [ -e "$story" ] || continue
        [ -e "${story%.feature}.test.ts" ] || basename "$story"
    done
}

# The project's own checks. The loop trusts these, never a session's word.
run_checks() {
    local out="$1"
    {
        echo "== lint" && npm run --silent lint &&
        echo "== typecheck" && npm run --silent typecheck &&
        echo "== lint:features" && npm run --silent lint:features &&
        echo "== test" && npm test --silent &&
        echo "== python tests" && python3 -m unittest discover -s tests &&
        echo "== validate" && python3 scripts/validate_repository.py . &&
        echo "== diff check" && git diff --check
    } >"$out" 2>&1
}

# Reads one field of the usage report for a stream-json file.
usage_field() {
    local file="$1" field="$2"
    node "$USAGE_TOOL" "$file" | node -e '
        let s = "";
        process.stdin.on("data", (d) => (s += d)).on("end", () => {
            const value = JSON.parse(s)[process.argv[1]];
            console.log(value === null || value === undefined ? "" : String(value));
        });
    ' "$field"
}

at_or_above_ceiling() {
    node -e 'process.exit(Number(process.argv[1]) >= Number(process.argv[2]) ? 0 : 1)' "$1" "$USAGE_CEILING"
}

# True when the sign-in is a Claude subscription and nothing else.
subscription_sign_in() {
    "$CLAUDE" auth status 2>/dev/null | node -e '
        let s = "";
        process.stdin.on("data", (d) => (s += d)).on("end", () => {
            let ok = false;
            try {
                const status = JSON.parse(s);
                ok = status.loggedIn === true && status.authMethod === "claude.ai" && status.apiProvider === "firstParty";
            } catch {}
            process.exit(ok ? 0 : 1);
        });
    '
}

# Everything a run needs before it starts. Only reads, so "--check" can use it.
preflight() {
    local problems=0
    local share='^(0?\.[0-9]*[1-9][0-9]*|1(\.0+)?)$'
    if ! command -v "$CLAUDE" >/dev/null 2>&1; then
        echo "missing: the '$CLAUDE' command (Claude Code CLI) is not on PATH"
        problems=1
    fi
    for tool in git node npm python3; do
        if ! command -v "$tool" >/dev/null 2>&1; then
            echo "missing: $tool"
            problems=1
        fi
    done
    [ -f "$PROMPT_FILE" ] || { echo "missing: $PROMPT_FILE"; problems=1; }
    [ -f "$USAGE_TOOL" ] || { echo "missing: $USAGE_TOOL"; problems=1; }
    [ -d "$STORY_DIR" ] || { echo "missing: $STORY_DIR"; problems=1; }
    [ -f "$ROOT/.local/secrets.env" ] || { echo "missing: .local/secrets.env (copy .env.example and fill it in)"; problems=1; }
    case "$MODEL" in
        *fable* | *Fable* | *mythos* | *Mythos* | *"[1m]"*)
            echo "refused: model '$MODEL' can be billed to usage credits"
            problems=1
            ;;
    esac
    # A value that does not compare as a number would switch the ceiling off.
    if ! [[ "$USAGE_CEILING" =~ $share ]]; then
        echo "refused: usage ceiling '$USAGE_CEILING' is not a number above 0 and at most 1, such as 0.80"
        problems=1
    fi
    if ! subscription_sign_in; then
        echo "Claude Code is not signed in with a Claude subscription."
        problems=1
    fi
    if [ -e "$LOCK" ]; then
        echo "Another build loop is running (or left $LOCK behind)."
        problems=1
    fi
    if [ -n "$(git status --porcelain)" ]; then
        echo "The working tree has uncommitted changes. Commit or stash them first."
        problems=1
    fi
    return "$problems"
}

report() {
    echo "Branch:            $(git rev-parse --abbrev-ref HEAD)"
    echo "Scenarios:         $(scenario_count)"
    echo "Not built yet:     $(not_built_count)"
    local unbound
    unbound="$(unbound_stories)"
    echo "Stories untested:  $(printf '%s' "$unbound" | grep -c . || true)"
    echo "Usage ceiling:     $USAGE_CEILING of a usage window"
    if [ -f "$BLOCKED_FILE" ]; then
        echo "Waiting on owner:  see $BLOCKED_FILE"
    fi
}

if [ "${1:-}" = "--check" ]; then
    ready=1
    preflight || ready=0
    if [ -e "$STOP_FILE" ]; then
        echo "A STOP file is present. Remove $STOP_FILE to run."
        ready=0
    fi
    [ "$ready" -eq 1 ] && echo "Ready to run." || echo "Not ready: fix the items above."
    report
    [ "$ready" -eq 1 ] || exit 2
    exit 0
fi

preflight || { echo "Not ready: fix the items above." >&2; exit 2; }

# Ends the running build session, if there is one, and returns once it is
# gone. A session that ignores the request is killed after ten seconds.
SESSION_PID=""
end_session() {
    local left=10
    [ -n "$SESSION_PID" ] || return 0
    kill "$SESSION_PID" 2>/dev/null || true
    while [ "$left" -gt 0 ] && kill -0 "$SESSION_PID" 2>/dev/null; do
        sleep 1 || true
        left=$((left - 1))
    done
    kill -KILL "$SESSION_PID" 2>/dev/null || true
    wait "$SESSION_PID" 2>/dev/null || true
    SESSION_PID=""
}

# However the loop ends, no session outlives it: one left behind would keep
# spending with nothing watching the ceiling. The lock goes last.
clean_up() {
    trap '' INT TERM HUP
    end_session
    rmdir "$LOCK" 2>/dev/null || true
}

# One loop at a time.
mkdir -p "$STATE_DIR"
if ! mkdir "$LOCK" 2>/dev/null; then
    echo "Another build loop is running (or left $LOCK behind)." >&2
    exit 2
fi
trap clean_up EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# The build commits to its own branch and never pushes.
if git show-ref --verify --quiet "refs/heads/$BRANCH"; then
    git switch --quiet "$BRANCH"
else
    git switch --quiet -c "$BRANCH"
fi

# Sleeps in short steps so a STOP file ends a long wait promptly.
wait_or_stop() {
    local left="$1"
    while [ "$left" -gt 0 ] && [ ! -e "$STOP_FILE" ]; do
        sleep $(( left < 30 ? left : 30 ))
        left=$((left - 30))
    done
}

# Waits until two minutes after a reset time given in epoch seconds, or the
# fallback wait when no time is known.
wait_for_reset() {
    local resets_at="$1" why="$2" wait_s
    if [ -n "$resets_at" ] && [ "$resets_at" -gt "$(date +%s)" ] 2>/dev/null; then
        wait_s=$(( resets_at - $(date +%s) + 120 ))
        say "$why: waiting $((wait_s / 60)) minutes, until just after the reset at $(date -r "$resets_at" '+%H:%M')"
    else
        wait_s=$((LIMIT_WAIT_MIN * 60))
        say "$why, no reset time known: waiting $LIMIT_WAIT_MIN minutes"
    fi
    wait_or_stop "$wait_s"
}

# A request was served from paid usage credits. Nothing may continue: leaving
# the script also ends a running session (see clean_up).
stop_for_credits() {
    local where="$1"
    : >"$STOP_FILE"
    say "STOPPED FOR GOOD: $where shows a request served from usage credits. The loop will not run again until the owner removes $STOP_FILE."
    exit 3
}

# A minimal request on the smallest model, to read the usage windows.
# Sets PROBE_UTILIZATION, PROBE_RESETS_AT, PROBE_WINDOW, PROBE_EVENTS.
probe_usage() {
    local file="$STATE_DIR/probe.jsonl"
    "$CLAUDE" -p "Reply with the single word OK. Do not use tools." --model haiku \
        --permission-mode auto --permission-prompts none \
        --output-format stream-json --verbose >"$file" 2>/dev/null || true
    if [ "$(usage_field "$file" usingCredits)" = "true" ] || [ "$(usage_field "$file" creditText)" = "true" ]; then
        stop_for_credits "a usage reading"
    fi
    PROBE_UTILIZATION="$(usage_field "$file" utilization)"
    PROBE_RESETS_AT="$(usage_field "$file" resetsAt)"
    PROBE_WINDOW="$(usage_field "$file" window)"
    PROBE_EVENTS="$(usage_field "$file" events)"
}

# Holds the loop until the usage windows have room. A reading that carries no
# usage information is treated as "full": never run blind.
wait_for_headroom() {
    while [ ! -e "$STOP_FILE" ]; do
        stop_when_out_of_time
        probe_usage
        if [ "${PROBE_EVENTS:-0}" = "0" ]; then
            wait_for_reset "" "usage could not be read"
            continue
        fi
        if at_or_above_ceiling "$PROBE_UTILIZATION"; then
            wait_for_reset "$PROBE_RESETS_AT" "the $PROBE_WINDOW usage window is ${PROBE_UTILIZATION} full (ceiling $USAGE_CEILING)"
            continue
        fi
        say "usage: the fullest window ($PROBE_WINDOW) is ${PROBE_UTILIZATION} full"
        return 0
    done
    return 1
}

# Runs one session. Sets ROUND_END to: finished | stop | timeout | ceiling.
run_round() {
    local round="$1" out="$2"
    ROUND_END="finished"
    ROUND_RESETS_AT=""
    "$CLAUDE" -p "$(cat "$PROMPT_FILE")" --model "$MODEL" \
        --permission-mode auto --permission-prompts none \
        --output-format stream-json --verbose >"$out" 2>"$out.err" &
    SESSION_PID=$!
    # Wall-clock time: each pass takes far longer than its 5 second sleep
    # on a loaded machine, so counting sleeps let a round overrun its limit.
    local started now waited=0 last_probe since_probe=0
    started="$(date +%s)"
    last_probe="$started"
    while kill -0 "$SESSION_PID" 2>/dev/null; do
        sleep 5
        now="$(date +%s)"
        waited=$((now - started))
        since_probe=$((now - last_probe))

        if [ "$(usage_field "$out" usingCredits)" = "true" ] || [ "$(usage_field "$out" creditText)" = "true" ]; then
            stop_for_credits "round $round"
        fi
        if at_or_above_ceiling "$(usage_field "$out" utilization)"; then
            ROUND_END="ceiling"
            ROUND_RESETS_AT="$(usage_field "$out" resetsAt)"
        elif [ "$since_probe" -ge $((PROBE_MINUTES * 60)) ]; then
            last_probe="$now"
            probe_usage
            if [ "${PROBE_EVENTS:-0}" = "0" ] || at_or_above_ceiling "$PROBE_UTILIZATION"; then
                ROUND_END="ceiling"
                ROUND_RESETS_AT="$PROBE_RESETS_AT"
            fi
        fi

        if [ "$ROUND_END" = "ceiling" ]; then
            say "round $round: a usage window reached the ceiling, ending the session"
        elif [ -e "$STOP_FILE" ]; then
            ROUND_END="stop"
            say "round $round: STOP file found, ending the session"
        elif [ "$waited" -ge $((ROUND_MINUTES * 60)) ]; then
            ROUND_END="timeout"
            say "round $round: longer than $ROUND_MINUTES minutes, ending the session"
        fi
        [ "$ROUND_END" = "finished" ] || break
    done
    end_session
}

set_aside_leftovers() {
    local label="$1"
    if [ -n "$(git status --porcelain)" ]; then
        if ! git stash push --include-untracked --quiet -m "build-loop: $label"; then
            say "stopped: uncommitted leftovers could not be stashed ($label)"
            exit 1
        fi
        say "uncommitted leftovers were stashed ($label)"
    fi
}

stop_when_out_of_time() {
    if [ $(( $(date +%s) - START_EPOCH )) -ge $((MAX_HOURS * 3600)) ]; then
        say "stopped: reached $MAX_HOURS hours"
        exit 1
    fi
}

START_EPOCH="$(date +%s)"
round=0
stalled=0
say "build loop started on branch $BRANCH: $(scenario_count) scenarios, $(not_built_count) not built yet, model $MODEL, usage ceiling $USAGE_CEILING"

while :; do
    if [ -e "$STOP_FILE" ]; then
        say "stopped: STOP file present ($STOP_FILE)"
        exit 4
    fi
    if [ "$round" -ge "$MAX_ROUNDS" ]; then
        say "stopped: reached $MAX_ROUNDS rounds"
        exit 1
    fi
    stop_when_out_of_time

    subscription_sign_in || { say "stopped: Claude Code is no longer signed in with a Claude subscription"; exit 2; }
    wait_for_headroom || continue

    round=$((round + 1))
    out="$STATE_DIR/round-$(printf '%03d' "$round").jsonl"
    head_before="$(git rev-parse HEAD)"
    left_before="$(not_built_count)"
    say "round $round: starting a fresh session ($left_before scenarios not built yet)"

    run_round "$round" "$out"

    if [ "$(usage_field "$out" usingCredits)" = "true" ] || [ "$(usage_field "$out" creditText)" = "true" ]; then
        stop_for_credits "round $round"
    fi

    # A session cut off by the ceiling or by a usage limit does not count as
    # a round; its chunk is redone after the reset.
    if [ "$ROUND_END" = "ceiling" ] || [ "$(usage_field "$out" limitText)" = "true" ]; then
        round=$((round - 1))
        set_aside_leftovers "cut off before a usage limit"
        wait_for_reset "$ROUND_RESETS_AT" "usage limit"
        continue
    fi

    set_aside_leftovers "round $round leftovers"

    checks="$STATE_DIR/round-$(printf '%03d' "$round").checks.log"
    left_after="$(not_built_count)"
    if run_checks "$checks"; then
        checks_ok=1
    else
        checks_ok=0
        say "round $round: checks failed, see $checks"
    fi
    say "round $round: finished ($ROUND_END), $left_after scenarios not built yet"

    if [ "$checks_ok" -eq 1 ] && [ "$left_after" -eq 0 ] && [ -z "$(unbound_stories)" ]; then
        say "done: every check passes and no scenario is marked not built yet"
        exit 0
    fi

    # A round the owner cut short is not a stall.
    [ "$ROUND_END" != "stop" ] || continue

    if [ "$(git rev-parse HEAD)" = "$head_before" ] && [ "$left_after" -ge "$left_before" ]; then
        stalled=$((stalled + 1))
        say "round $round: no progress ($stalled of $STALL_ROUNDS)"
        if [ "$stalled" -ge "$STALL_ROUNDS" ]; then
            say "stopped: $STALL_ROUNDS rounds in a row without progress"
            [ -f "$BLOCKED_FILE" ] && say "the build is waiting on the owner: see $BLOCKED_FILE"
            exit 1
        fi
    else
        stalled=0
    fi
done
