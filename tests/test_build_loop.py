from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import time
import unittest


ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ("build-loop.sh", "build-loop-prompt.md", "build-loop-usage.mjs")

# Signs in, reads the usage windows as the test says, and as a session leaves a
# file behind without committing it. A "long" session records its process id and
# stays alive; a "deaf" one also ignores the request to end.
CLAUDE = """#!/bin/sh
credits='{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","isUsingOverage":true}}'
case "$*" in
    "auth status")
        if [ -e "$WORLD/signed-out" ]; then echo '{"loggedIn":false}'; exit 1; fi
        echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}' ;;
    *"--model haiku"*)
        echo reading >>"$WORLD/readings"
        if [ -e "$WORLD/unread" ]; then exit 0; fi
        if [ -e "$WORLD/unread-once" ]; then rm "$WORLD/unread-once"; exit 0; fi
        if [ -e "$WORLD/credits-in-reading" ] && [ "$(wc -l <"$WORLD/readings")" -gt 1 ]; then
            until [ -s "$WORLD/session.pid" ]; do /bin/sleep 0.05; done
            echo "$credits"
            exit 0
        fi
        echo '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","unifiedWindows":{"five_hour":{"utilization":0.1}}}}' ;;
    *)
        echo session >>"$WORLD/sessions"
        if [ -e "$WORLD/deaf" ]; then trap '' TERM; fi
        if [ -e "$WORLD/credits-in-session" ]; then echo "$credits"; fi
        if [ -e "$WORLD/long" ]; then echo $$ >"$WORLD/session.pid"; exec /bin/sleep 300; fi
        echo half-done >leftover.txt ;;
esac
"""

# One hour passes with every sleep.
SLEEP = """#!/bin/sh
echo $(( $(cat "$WORLD/clock") + 3600 )) >"$WORLD/clock"
"""

DATE = """#!/bin/sh
if [ -e "$WORLD/broken-clock" ]; then exit 1; fi
if [ "$1" = "+%s" ]; then cat "$WORLD/clock"; else exec /bin/date "$@"; fi
"""

NPM = """#!/bin/sh
echo "scenarios=2 wip=1"
"""

# Notes a session that is still alive when the lock is removed.
RMDIR = """#!/bin/sh
if [ -s "$WORLD/session.pid" ] && kill -0 "$(cat "$WORLD/session.pid")" 2>/dev/null; then
    touch "$WORLD/unlocked-too-early"
fi
exec /bin/rmdir "$@"
"""

GIT = """#!/bin/sh
if [ "$1 $2" = "stash push" ]; then echo "cannot stash" >&2; exit 1; fi
exec "$REAL_GIT" "$@"
"""

# The clock runs an hour with every pass, so only a very long round lasts
# until the test ends it.
LONG_ROUND = {"BUILD_LOOP_ROUND_MINUTES": "1000000"}


class BuildLoopTests(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.world = Path(directory.name)
        self.addCleanup(self._kill_session)
        self.project = self.world / "project"
        self.state = self.project / ".local" / "build-loop"
        self.bin = self.world / "bin"
        self.bin.mkdir()
        (self.world / "clock").write_text("1000000\n", encoding="utf-8")
        for name, text in (
            ("claude", CLAUDE),
            ("sleep", SLEEP),
            ("date", DATE),
            ("npm", NPM),
            ("rmdir", RMDIR),
        ):
            self._write_command(name, text)
        (self.project / "scripts").mkdir(parents=True)
        for name in SCRIPTS:
            shutil.copy(ROOT / "scripts" / name, self.project / "scripts" / name)
        (self.project / "tests" / "assistant").mkdir(parents=True)
        (self.project / ".local").mkdir()
        (self.project / ".local" / "secrets.env").touch()
        (self.project / ".gitignore").write_text(".local/\n", encoding="utf-8")
        for command in (
            ("init", "--quiet"),
            ("add", "."),
            ("commit", "--quiet", "--message", "start"),
        ):
            subprocess.run(
                ["git", *command], cwd=self.project, env=self._environment(), check=True
            )

    def test_no_round_starts_after_a_wait_that_used_up_the_hours(self) -> None:
        (self.world / "unread-once").touch()
        result = self._run_loop(BUILD_LOOP_MAX_HOURS="1", BUILD_LOOP_LIMIT_WAIT_MIN="1")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("usage could not be read", result.stdout)
        self.assertIn("stopped: reached 1 hours", result.stdout)
        self.assertFalse((self.world / "sessions").exists(), result.stdout)

    def test_usage_that_is_never_read_stops_at_the_hour_limit(self) -> None:
        (self.world / "unread").touch()
        result = self._run_loop(BUILD_LOOP_MAX_HOURS="3", BUILD_LOOP_LIMIT_WAIT_MIN="1")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("usage could not be read", result.stdout)
        self.assertIn("stopped: reached 3 hours", result.stdout)
        self.assertFalse((self.world / "sessions").exists(), result.stdout)

    def test_leftovers_that_cannot_be_stashed_stop_the_loop(self) -> None:
        self._write_command("git", GIT)
        result = self._run_loop(BUILD_LOOP_MAX_ROUNDS="1")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("could not be stashed", result.stdout)
        self.assertNotIn("leftovers were stashed", result.stdout)
        self.assertNotIn("round 1: finished", result.stdout)
        self.assertTrue((self.project / "leftover.txt").exists())

    def test_credits_in_a_reading_during_a_round_end_the_session(self) -> None:
        self._flag("long", "credits-in-reading")
        result = self._run_loop(**LONG_ROUND)
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        self.assertIn("a usage reading shows a request served from usage credits", result.stdout)
        self.assertTrue((self.state / "STOP").exists())
        self._assert_nothing_left_running()

    def test_credits_in_the_session_output_end_the_session(self) -> None:
        self._flag("long", "credits-in-session")
        result = self._run_loop(**LONG_ROUND)
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        self.assertIn("round 1 shows a request served from usage credits", result.stdout)
        self.assertTrue((self.state / "STOP").exists())
        self._assert_nothing_left_running()

    def test_sigterm_during_a_round_ends_the_session(self) -> None:
        self._assert_signal_ends_the_session(signal.SIGTERM)

    def test_sighup_during_a_round_ends_the_session(self) -> None:
        self._assert_signal_ends_the_session(signal.SIGHUP)

    def test_sigint_during_a_round_ends_the_session(self) -> None:
        self._assert_signal_ends_the_session(signal.SIGINT)

    def test_an_error_during_a_round_ends_the_session(self) -> None:
        self._flag("long")
        loop = self._start_loop(**LONG_ROUND)
        self._wait_for_session()
        self._flag("broken-clock")
        output, _ = loop.communicate(timeout=30)
        self.assertEqual(loop.returncode, 1, output)
        self._assert_nothing_left_running()

    def test_a_session_that_ignores_sigterm_is_killed_when_the_loop_ends(self) -> None:
        self._flag("deaf")
        self._assert_signal_ends_the_session(signal.SIGTERM)

    def test_a_session_that_ignores_sigterm_is_killed_when_its_round_ends(self) -> None:
        self._flag("long", "deaf")
        result = self._run_loop(BUILD_LOOP_ROUND_MINUTES="60", BUILD_LOOP_MAX_ROUNDS="1")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("longer than 60 minutes, ending the session", result.stdout)
        self.assertIn("stopped: reached 1 rounds", result.stdout)
        self._assert_nothing_left_running()

    def test_a_ceiling_that_is_no_share_of_a_window_is_refused(self) -> None:
        for ceiling in ("80%", "0,80", "80", "0", "0.0", "-0.5", "1.01", "abc", "", " ", "Infinity"):
            for arguments in ((), ("--check",)):
                with self.subTest(ceiling=ceiling, arguments=arguments):
                    result = self._run_loop(
                        *arguments, BUILD_LOOP_USAGE_CEILING=ceiling, BUILD_LOOP_MAX_ROUNDS="0"
                    )
                    self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                    self.assertIn("refused: usage ceiling", result.stdout)
                    self.assertNotIn("Ready to run.", result.stdout)
                    self.assertFalse((self.world / "readings").exists())
                    self.assertFalse((self.world / "sessions").exists())

    def test_a_refused_window_reads_as_full_and_a_warned_one_as_nearly_full(self) -> None:
        # A ceiling of 1 is allowed, so a window that refuses requests must
        # reach it; one that only warns still serves requests and must not.
        for status, used, expected in (
            ("rejected", 0.5, 1),
            ("some_new_refusal", 0.5, 1),
            ("allowed_warning", 0.5, 0.99),
            ("allowed_warning", 0.995, 0.995),
            ("allowed", 0.5, 0.5),
        ):
            with self.subTest(status=status, used=used):
                reading = self.world / "reading.jsonl"
                reading.write_text(
                    json.dumps(
                        {
                            "type": "rate_limit_event",
                            "rate_limit_info": {
                                "status": status,
                                "unifiedWindows": {"five_hour": {"utilization": used}},
                            },
                        }
                    )
                    + "\n",
                    encoding="utf-8",
                )
                result = subprocess.run(
                    ["node", str(ROOT / "scripts" / "build-loop-usage.mjs"), str(reading)],
                    capture_output=True,
                    text=True,
                    check=True,
                )
                self.assertEqual(json.loads(result.stdout)["utilization"], expected)

    def test_a_ceiling_that_is_a_share_of_a_window_is_accepted(self) -> None:
        for settings in ({}, *({"BUILD_LOOP_USAGE_CEILING": c} for c in ("1", "1.0", "0.5", ".8"))):
            with self.subTest(settings=settings):
                result = self._run_loop("--check", **settings)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertIn("Ready to run.", result.stdout)

    def test_check_reports_ready_and_changes_nothing(self) -> None:
        before = self._repository_state()
        result = self._run_loop("--check")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("Ready to run.", result.stdout)
        self.assertEqual(self._repository_state(), before)
        self.assertFalse((self.world / "readings").exists())
        self.assertFalse((self.world / "sessions").exists())

    def test_check_is_not_ready_when_signed_out(self) -> None:
        self._flag("signed-out")
        self._assert_check_not_ready("not signed in with a Claude subscription")

    def test_check_is_not_ready_when_another_loop_holds_the_lock(self) -> None:
        (self.state / "lock").mkdir(parents=True)
        self._assert_check_not_ready("Another build loop is running")

    def test_check_is_not_ready_when_the_working_tree_is_dirty(self) -> None:
        (self.project / "unfinished.txt").touch()
        self._assert_check_not_ready("uncommitted changes")

    def test_check_is_not_ready_when_a_stop_file_is_present(self) -> None:
        self.state.mkdir()
        (self.state / "STOP").touch()
        self._assert_check_not_ready("STOP file")

    def test_a_run_that_is_not_ready_starts_nothing(self) -> None:
        (self.state / "lock").mkdir(parents=True)
        before = self._repository_state()
        result = self._run_loop()
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertEqual(self._repository_state(), before)
        self.assertFalse((self.world / "readings").exists())

    def test_a_stop_file_at_the_start_has_its_own_exit_status(self) -> None:
        self.state.mkdir()
        (self.state / "STOP").touch()
        result = self._run_loop()
        self.assertEqual(result.returncode, 4, result.stdout + result.stderr)
        self.assertIn("stopped: STOP file present", result.stdout)
        self.assertFalse((self.world / "sessions").exists())
        self._assert_nothing_left_running()

    def test_a_stop_file_during_a_round_has_its_own_exit_status(self) -> None:
        self._flag("long")
        # One round without progress would otherwise count as a stall.
        loop = self._start_loop(**LONG_ROUND, BUILD_LOOP_STALL_ROUNDS="1")
        self._wait_for_session()
        (self.state / "STOP").touch()
        output, _ = loop.communicate(timeout=30)
        self.assertEqual(loop.returncode, 4, output)
        self.assertIn("round 1: STOP file found, ending the session", output)
        self._assert_nothing_left_running()

    def _assert_signal_ends_the_session(self, number: signal.Signals) -> None:
        self._flag("long")
        loop = self._start_loop(**LONG_ROUND)
        self._wait_for_session()
        loop.send_signal(number)
        output, _ = loop.communicate(timeout=30)
        self.assertEqual(loop.returncode, 128 + number, output)
        self._assert_nothing_left_running()

    def _assert_check_not_ready(self, reason: str) -> None:
        before = self._repository_state()
        result = self._run_loop("--check")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn(reason, result.stdout)
        self.assertIn("Not ready", result.stdout)
        self.assertNotIn("Ready to run.", result.stdout)
        self.assertEqual(self._repository_state(), before)
        self.assertFalse((self.world / "readings").exists())

    def _assert_nothing_left_running(self) -> None:
        pid = self._session_pid()
        if pid is not None:
            with self.assertRaises(ProcessLookupError, msg="the session is still running"):
                os.kill(pid, 0)
        self.assertFalse((self.world / "unlocked-too-early").exists())
        self.assertFalse((self.state / "lock").exists())

    def _repository_state(self) -> tuple[str, list[str]]:
        branches = subprocess.run(
            ["git", "branch", "--list"],
            cwd=self.project,
            env=self._environment(),
            text=True,
            capture_output=True,
            check=True,
        ).stdout
        files = (
            str(path.relative_to(self.project))
            for path in self.project.rglob("*")
            if ".git" not in path.relative_to(self.project).parts
        )
        return branches, sorted(files)

    def _flag(self, *names: str) -> None:
        for name in names:
            (self.world / name).touch()

    def _session_pid(self) -> int | None:
        path = self.world / "session.pid"
        text = path.read_text(encoding="utf-8").strip() if path.exists() else ""
        return int(text) if text else None

    def _wait_for_session(self) -> None:
        deadline = time.monotonic() + 30
        while self._session_pid() is None:
            self.assertLess(time.monotonic(), deadline, "no session started")
            time.sleep(0.05)

    def _kill_session(self) -> None:
        pid = self._session_pid()
        if pid is not None:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass

    def _write_command(self, name: str, text: str) -> None:
        path = self.bin / name
        path.write_text(text, encoding="utf-8")
        path.chmod(0o755)

    def _environment(self, **settings: str) -> dict[str, str]:
        return {
            "PATH": f"{self.bin}{os.pathsep}{os.environ['PATH']}",
            "HOME": str(self.world),
            "WORLD": str(self.world),
            "REAL_GIT": shutil.which("git") or "git",
            "GIT_AUTHOR_NAME": "test",
            "GIT_AUTHOR_EMAIL": "test@example.invalid",
            "GIT_COMMITTER_NAME": "test",
            "GIT_COMMITTER_EMAIL": "test@example.invalid",
            **settings,
        }

    def _start_loop(self, **settings: str) -> subprocess.Popen[str]:
        def default_signals() -> None:
            # A test run in the background may itself ignore these.
            signal.signal(signal.SIGINT, signal.SIG_DFL)
            signal.signal(signal.SIGHUP, signal.SIG_DFL)

        loop = subprocess.Popen(
            [str(self.project / "scripts" / "build-loop.sh")],
            cwd=self.project,
            env=self._environment(**settings),
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            preexec_fn=default_signals,
        )

        def end() -> None:
            loop.kill()
            loop.communicate()

        self.addCleanup(end)
        return loop

    def _run_loop(self, *arguments: str, **settings: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [str(self.project / "scripts" / "build-loop.sh"), *arguments],
            cwd=self.project,
            env=self._environment(**settings),
            text=True,
            capture_output=True,
            check=False,
            timeout=60,
        )


if __name__ == "__main__":
    unittest.main()
