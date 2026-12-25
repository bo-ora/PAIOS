from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ("build-loop.sh", "build-loop-prompt.md", "build-loop-usage.mjs")

# Signs in, reads the usage windows as the test says, and as a session leaves a
# file behind without committing it.
CLAUDE = """#!/bin/sh
case "$*" in
    "auth status")
        echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}' ;;
    *"--model haiku"*)
        if [ -e "$WORLD/unread" ]; then exit 0; fi
        if [ -e "$WORLD/unread-once" ]; then rm "$WORLD/unread-once"; exit 0; fi
        echo '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","unifiedWindows":{"five_hour":{"utilization":0.1}}}}' ;;
    *)
        echo session >>"$WORLD/sessions"
        echo half-done >leftover.txt ;;
esac
"""

# One hour passes with every sleep.
SLEEP = """#!/bin/sh
echo $(( $(cat "$WORLD/clock") + 3600 )) >"$WORLD/clock"
"""

DATE = """#!/bin/sh
if [ "$1" = "+%s" ]; then cat "$WORLD/clock"; else exec /bin/date "$@"; fi
"""

NPM = """#!/bin/sh
echo "scenarios=2 wip=1"
"""

GIT = """#!/bin/sh
if [ "$1 $2" = "stash push" ]; then echo "cannot stash" >&2; exit 1; fi
exec "$REAL_GIT" "$@"
"""


class BuildLoopTests(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.world = Path(directory.name)
        self.project = self.world / "project"
        self.bin = self.world / "bin"
        self.bin.mkdir()
        (self.world / "clock").write_text("1000000\n", encoding="utf-8")
        for name, text in (
            ("claude", CLAUDE),
            ("sleep", SLEEP),
            ("date", DATE),
            ("npm", NPM),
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

    def _run_loop(self, **settings: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [str(self.project / "scripts" / "build-loop.sh")],
            cwd=self.project,
            env=self._environment(**settings),
            text=True,
            capture_output=True,
            check=False,
            timeout=60,
        )


if __name__ == "__main__":
    unittest.main()
