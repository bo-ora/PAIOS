#!/usr/bin/env python3
"""Validate PAIOS knowledge artifacts without external dependencies."""

from __future__ import annotations

import argparse
import json
import re
import subprocess
from pathlib import Path
from typing import Iterable


REQUIRED_SCENARIO_KEYS = {
    "id",
    "version",
    "capability",
    "purpose",
    "prompt",
    "fixture",
    "environment",
    "assertions",
    "prohibited",
    "scoring",
}

MARKDOWN_RULES = {
    "docs/architecture/decisions": [
        "## Context",
        "## Decision",
        "## Alternatives Considered",
        "## Consequences",
        "## Validation",
    ],
    "docs/sessions": [
        "## Objective",
        "## Outcome",
        "## Artifacts",
        "## Decisions",
        "## Verification",
        "## Blockers and Open Questions",
        "## Process Audit",
        "## Follow-up",
    ],
    "docs/audits": [
        "## Expected Behavior",
        "## Observed Behavior",
        "## Effective Patterns",
        "## Failures and Deviations",
        "## Root Causes",
        "## Improvements",
        "## Token Efficiency",
    ],
}

ROADMAP_PATH = "docs/ROADMAP.md"
ROADMAP_PAGE_PATH = "docs/roadmap.html"


def _tracked_files(root: Path) -> list[str]:
    result = subprocess.run(
        ["git", "ls-files"],
        cwd=root,
        check=False,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        return []
    return [line for line in result.stdout.splitlines() if line]


def _validate_markdown(root: Path) -> list[str]:
    errors: list[str] = []
    for directory, headings in MARKDOWN_RULES.items():
        base = root / directory
        if not base.exists():
            continue
        for path in sorted(base.glob("*.md")):
            content = path.read_text(encoding="utf-8")
            for heading in headings:
                if heading not in content:
                    errors.append(f"{path.relative_to(root)}: missing {heading}")
    return errors


def _validate_scenarios(root: Path) -> list[str]:
    errors: list[str] = []
    base = root / "evals/codex/scenarios"
    if not base.exists():
        return errors
    for path in sorted(base.glob("*.json")):
        relative = path.relative_to(root)
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            errors.append(f"{relative}: invalid JSON: {exc.msg}")
            continue
        missing = sorted(REQUIRED_SCENARIO_KEYS - set(data))
        if missing:
            errors.append(f"{relative}: missing keys: {', '.join(missing)}")
        if not isinstance(data.get("assertions"), list) or not data.get("assertions"):
            errors.append(f"{relative}: assertions must be a non-empty list")
        if not isinstance(data.get("prohibited"), list):
            errors.append(f"{relative}: prohibited must be a list")
    return errors


def _roadmap_statuses(content: str) -> dict[int, str]:
    """Phase number to state, from the rows of the phase table."""
    rows = re.findall(
        r"^\|\s*\*\*(\d+)\b[^|]*\|\s*`([^`]+)`", content, flags=re.MULTILINE
    )
    return {int(number): status for number, status in rows}


def _roadmap_dependencies(content: str) -> dict[int, set[int]]:
    """Phase number to the phases it depends on, from the Mermaid arrows."""
    dependencies: dict[int, set[int]] = {}
    for block in re.findall(r"^```mermaid\n(.*?)^```", content, re.DOTALL | re.MULTILINE):
        for line in block.splitlines():
            nodes = [re.match(r"\s*P(\d+)\b", part) for part in line.split("-->")]
            for before, after in zip(nodes, nodes[1:]):
                if before and after:
                    dependencies.setdefault(int(after[1]), set()).add(int(before[1]))
    return dependencies


def _phase_names(numbers: set[int]) -> str:
    return ", ".join(f"Phase {number}" for number in sorted(numbers)) or "nothing"


def _validate_roadmap_page(root: Path) -> list[str]:
    roadmap, page = root / ROADMAP_PATH, root / ROADMAP_PAGE_PATH
    if not roadmap.exists():
        return []
    if not page.exists():
        return [f"{ROADMAP_PAGE_PATH}: missing, {ROADMAP_PATH} exists"]
    block = re.search(
        r'<script type="application/json" id="roadmap-data">(.*?)</script>',
        page.read_text(encoding="utf-8"),
        flags=re.DOTALL,
    )
    if block is None:
        return [f"{ROADMAP_PAGE_PATH}: missing roadmap-data block"]
    try:
        data = json.loads(block[1])
        phases = data["phases"]
        current = data["currentPhase"]
        number_of = {phase["id"]: phase["number"] for phase in phases}
        listed = [
            (
                phase["number"],
                phase["status"],
                {number_of[name] for name in phase["dependsOn"]},
            )
            for phase in phases
        ]
    except json.JSONDecodeError as exc:
        return [f"{ROADMAP_PAGE_PATH}: invalid JSON: {exc.msg}"]
    except (KeyError, TypeError) as exc:
        return [f"{ROADMAP_PAGE_PATH}: malformed roadmap-data: {exc}"]

    content = roadmap.read_text(encoding="utf-8")
    statuses = _roadmap_statuses(content)
    dependencies = _roadmap_dependencies(content)
    errors: list[str] = []
    seen: set[int] = set()
    for number, status, depends_on in listed:
        prefix = f"{ROADMAP_PAGE_PATH}: Phase {number}"
        if number in seen:
            errors.append(f"{prefix} is listed more than once")
            continue
        seen.add(number)
        if number not in statuses:
            errors.append(
                f"{prefix} is listed as {status}, {ROADMAP_PATH} does not have it"
            )
            continue
        if status != statuses[number]:
            errors.append(
                f"{prefix} status is {status}, {ROADMAP_PATH} says {statuses[number]}"
            )
        expected = dependencies.get(number, set())
        if depends_on != expected:
            errors.append(
                f"{prefix} depends on {_phase_names(depends_on)}, "
                f"{ROADMAP_PATH} says {_phase_names(expected)}"
            )
    for number in sorted(set(statuses) - seen):
        errors.append(
            f"{ROADMAP_PAGE_PATH}: Phase {number} is missing, "
            f"{ROADMAP_PATH} lists it as {statuses[number]}"
        )
    if current not in number_of:
        errors.append(
            f"{ROADMAP_PAGE_PATH}: currentPhase {current} is not a listed phase"
        )
    return errors


def _validate_tracked_files(tracked_files: Iterable[str]) -> list[str]:
    return [
        f"{path}: raw session file is tracked"
        for path in tracked_files
        if path == ".local/paios-sessions"
        or path.startswith(".local/paios-sessions/")
    ]


def validate_repository(
    root: Path, tracked_files: Iterable[str] | None = None
) -> list[str]:
    root = root.resolve()
    tracked = list(tracked_files) if tracked_files is not None else _tracked_files(root)
    return [
        *_validate_markdown(root),
        *_validate_scenarios(root),
        *_validate_roadmap_page(root),
        *_validate_tracked_files(tracked),
    ]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", nargs="?", default=".", type=Path)
    args = parser.parse_args()
    errors = validate_repository(args.root)
    if errors:
        for error in errors:
            print(f"ERROR: {error}")
        return 1
    print("Repository knowledge validation passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
