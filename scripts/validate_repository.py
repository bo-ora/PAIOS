#!/usr/bin/env python3
"""Validate PAIOS knowledge artifacts without external dependencies."""

from __future__ import annotations

import argparse
import json
import re
import subprocess
from pathlib import Path
from typing import Any, Callable, Iterable, NamedTuple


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
FEATURES_PATH = "tests/assistant"
# The phase whose scenarios live in FEATURES_PATH, and the meter that counts them.
SCENARIO_PHASE = 9
SCENARIO_METER = "Scenarios passing"

# A phase number to the numbers of the phases before it.
Arrows = dict[int, set[int]]


class RoadmapRow(NamedTuple):
    title: str
    status: str
    depends_on: set[int]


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


def _roadmap_rows(content: str) -> tuple[dict[int, RoadmapRow], list[str]]:
    """The phase table by phase number, and an error for each unreadable row."""
    rows: dict[int, RoadmapRow] = {}
    errors: list[str] = []
    dependency_column = 0
    for line in content.splitlines():
        cells = [cell.strip() for cell in re.split(r"(?<!\\)\|", line)]
        if "Phase" in cells and "Depends on" in cells:
            dependency_column = cells.index("Depends on")
        phase = re.match(r"\*\*(\d+)\b", cells[1]) if len(cells) > 2 else None
        if phase is None:
            continue
        number = int(phase[1])
        title = re.match(r"\*\*\d+\s*[—–-]\s*(.+?)\*\*", cells[1])
        status = re.match(r"`([^`]+)`", cells[2])
        if not title or not status or not 0 < dependency_column < len(cells):
            errors.append(
                f"{ROADMAP_PATH}: cannot read the phase table row of Phase {number}"
            )
            continue
        rows[number] = RoadmapRow(
            title[1], status[1], _hard_dependencies(cells[dependency_column])
        )
    return rows, errors


def _hard_dependencies(cell: str) -> set[int]:
    """Phase numbers named before a word that makes the rest of the cell soft."""
    hard = re.split(r"\b(?:informed|with|validated)\b", cell, flags=re.IGNORECASE)[0]
    numbers: set[int] = set()
    for first, last in re.findall(r"(\d+)(?:\s*[–-]\s*(\d+))?", hard):
        numbers.update(range(int(first), int(last or first) + 1))
    return numbers


def _roadmap_arrows(content: str) -> tuple[Arrows, Arrows, list[str]]:
    """Solid and dotted Mermaid arrows, each as phase to the phases before it."""
    solid: Arrows = {}
    dotted: Arrows = {}
    errors: list[str] = []
    for block in re.findall(r"^```mermaid\n(.*?)^```", content, re.DOTALL | re.MULTILINE):
        for line in block.splitlines():
            line = line.strip()
            without_labels = re.sub(r'"[^"]*"', "", line)
            if line.startswith("%%") or not re.search(
                r"--|-\.|==|~~~|->", without_labels
            ):
                continue
            if not re.fullmatch(r"P\d+(?:\s*(?:-->|-\.->)\s*P\d+)+\s*;?", line):
                errors.append(f"{ROADMAP_PATH}: cannot read the diagram arrow: {line}")
                continue
            phases = [int(number) for number in re.findall(r"P(\d+)", line)]
            for before, arrow, after in zip(
                phases, re.findall(r"-->|-\.->", line), phases[1:]
            ):
                arrows = solid if arrow == "-->" else dotted
                arrows.setdefault(after, set()).add(before)
    return solid, dotted, errors


def _load_roadmap_data(page: Path) -> tuple[Any, list[str]]:
    """The page's data once its shape is safe to read, or the reasons it is not."""
    try:
        content = page.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        return None, [f"{ROADMAP_PAGE_PATH}: not valid UTF-8"]
    block = re.search(
        r'<script type="application/json" id="roadmap-data">(.*?)</script>',
        content,
        flags=re.DOTALL,
    )
    if block is None:
        return None, [f"{ROADMAP_PAGE_PATH}: missing roadmap-data block"]
    try:
        data = json.loads(block[1])
    except json.JSONDecodeError as exc:
        return None, [f"{ROADMAP_PAGE_PATH}: invalid JSON: {exc.msg}"]
    return data, [
        f"{ROADMAP_PAGE_PATH}: {error}" for error in _roadmap_shape_errors(data)
    ]


def _is_text(value: Any) -> bool:
    return isinstance(value, str)


def _is_count(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def _is_list_of(check: Callable[[Any], bool]) -> Callable[[Any], bool]:
    return lambda value: isinstance(value, list) and all(map(check, value))


def _is_object_with(**fields: Callable[[Any], bool]) -> Callable[[Any], bool]:
    return lambda value: isinstance(value, dict) and all(
        name in value and check(value[name]) for name, check in fields.items()
    )


def _is_open_item(value: Any) -> bool:
    return _is_text(value) or (
        _is_object_with(text=_is_text)(value)
        and isinstance(value.get("owner", False), bool)
    )


# Every field the page's script reads, with what it has to be.
PHASE_FIELDS: dict[str, tuple[Callable[[Any], bool], str]] = {
    "id": (_is_text, "text"),
    "number": (_is_count, "a whole number"),
    "title": (_is_text, "text"),
    "status": (_is_text, "text"),
    "value": (_is_text, "text"),
    "dependsOn": (_is_list_of(_is_text), "a list of phase ids"),
    "informedBy": (_is_list_of(_is_text), "a list of phase ids"),
    "built": (_is_list_of(_is_text), "a list of texts"),
    "left": (
        _is_list_of(_is_open_item),
        'a list of texts or {"text": text, "owner": true or false}',
    ),
    "done": (_is_list_of(_is_text), "a list of texts"),
    "links": (
        _is_list_of(_is_object_with(label=_is_text, href=_is_text)),
        "a list of {label, href}",
    ),
    "features": (
        _is_list_of(_is_object_with(title=_is_text, built=_is_count, total=_is_count)),
        "a list of {title, built, total}",
    ),
    "meters": (
        _is_list_of(_is_object_with(label=_is_text, built=_is_count, total=_is_count)),
        "a list of {label, built, total}",
    ),
}


def _roadmap_shape_errors(data: Any) -> list[str]:
    if not isinstance(data, dict):
        return ["roadmap-data must be an object"]
    errors: list[str] = []
    for name in ("goal", "currentPhase"):
        if not _is_text(data.get(name)):
            errors.append(f"roadmap-data: {name} must be text")
    phases = data.get("phases")
    if not isinstance(phases, list) or not phases:
        return [*errors, "roadmap-data: phases must be a non-empty list"]
    for index, phase in enumerate(phases):
        if not isinstance(phase, dict):
            errors.append(f"roadmap-data: phases[{index}] must be an object")
            continue
        for name, (check, expected) in PHASE_FIELDS.items():
            optional = name == "meters" or (
                name == "features" and phase.get("number") != SCENARIO_PHASE
            )
            if name not in phase and optional:
                continue
            if not check(phase.get(name)):
                errors.append(
                    f"roadmap-data: phases[{index}].{name} must be {expected}"
                )
    if errors:
        return errors
    ids = {phase["id"] for phase in phases}
    for index, phase in enumerate(phases):
        for name in ("dependsOn", "informedBy"):
            for unknown in sorted(set(phase[name]) - ids):
                errors.append(
                    f"roadmap-data: phases[{index}].{name} names {unknown}, "
                    "which is not a listed phase"
                )
    if data["currentPhase"] not in ids:
        errors.append(
            f"roadmap-data: currentPhase {data['currentPhase']} is not a listed phase"
        )
    return errors


def _phase_names(numbers: Iterable[int]) -> str:
    return ", ".join(f"Phase {number}" for number in sorted(numbers)) or "nothing"


def _check_phases(phases: list[Any], rows: dict[int, RoadmapRow]) -> list[str]:
    errors: list[str] = []
    seen: set[int] = set()
    seen_ids: set[str] = set()
    for phase in phases:
        number = phase["number"]
        prefix = f"{ROADMAP_PAGE_PATH}: Phase {number}"
        if number in seen or phase["id"] in seen_ids:
            errors.append(f"{prefix} is listed more than once")
            continue
        seen.add(number)
        seen_ids.add(phase["id"])
        if number not in rows:
            errors.append(
                f"{prefix} is listed as {phase['status']}, "
                f"{ROADMAP_PATH} does not have it"
            )
            continue
        for name in ("title", "status"):
            expected = getattr(rows[number], name)
            if phase[name] != expected:
                errors.append(
                    f"{prefix} {name} is {phase[name]}, {ROADMAP_PATH} says {expected}"
                )
    for number in sorted(set(rows) - seen):
        errors.append(
            f"{ROADMAP_PAGE_PATH}: Phase {number} is missing, "
            f"{ROADMAP_PATH} lists it as {rows[number].status}"
        )
    return errors


def _check_dependencies(
    phases: list[Any], rows: dict[int, RoadmapRow], solid: Arrows, dotted: Arrows
) -> list[str]:
    errors: list[str] = []
    number_of = {phase["id"]: phase["number"] for phase in phases}
    waits_for: Arrows = {}
    for phase in phases:
        number = phase["number"]
        prefix = f"{ROADMAP_PAGE_PATH}: Phase {number}"
        hard = {number_of[name] for name in phase["dependsOn"]}
        soft = {number_of[name] for name in phase["informedBy"]}
        waits_for[number] = hard | soft
        if number in rows and hard != rows[number].depends_on:
            errors.append(
                f"{prefix} depends on {_phase_names(hard)}, the {ROADMAP_PATH} "
                f"table says {_phase_names(rows[number].depends_on)}"
            )
        if soft != dotted.get(number, set()):
            errors.append(
                f"{prefix} is informed by {_phase_names(soft)}, the dotted "
                f"{ROADMAP_PATH} diagram arrows say "
                f"{_phase_names(dotted.get(number, set()))}"
            )
    for number in sorted(set(rows) | set(solid)):
        expected = rows[number].depends_on if number in rows else set()
        if solid.get(number, set()) != expected:
            errors.append(
                f"{ROADMAP_PATH}: Phase {number} has solid diagram arrows from "
                f"{_phase_names(solid.get(number, set()))}, the table says "
                f"{_phase_names(expected)}"
            )
    for number in sorted(set(dotted) - set(waits_for)):
        errors.append(
            f"{ROADMAP_PATH}: dotted diagram arrows lead to Phase {number}, "
            f"{ROADMAP_PAGE_PATH} does not have it"
        )
    circle = _circular_phases(waits_for)
    if circle:
        errors.append(
            f"{ROADMAP_PAGE_PATH}: phases wait for each other: {_phase_names(circle)}"
        )
    return errors


def _circular_phases(waits_for: Arrows) -> set[int]:
    """Phases left over once every phase that can be put in order is removed."""
    left = {number: set(before) for number, before in waits_for.items()}
    while True:
        ready = {number for number, before in left.items() if not before & set(left)}
        if not ready:
            return set(left)
        for number in ready:
            del left[number]


def _check_current_phase(data: Any, content: str) -> list[str]:
    line = re.search(r"^- Current phase: \*\*Phase (\d+)\b", content, re.MULTILINE)
    if line is None:
        return [f"{ROADMAP_PATH}: missing the Current phase line"]
    current = next(
        phase["number"]
        for phase in data["phases"]
        if phase["id"] == data["currentPhase"]
    )
    if current == int(line[1]):
        return []
    return [
        f"{ROADMAP_PAGE_PATH}: currentPhase is Phase {current}, "
        f"{ROADMAP_PATH} says Phase {line[1]}"
    ]


def _scenario_counts(base: Path) -> dict[str, tuple[int, int]]:
    """Feature title to its scenarios without a @wip tag and all its scenarios."""
    counts: dict[str, tuple[int, int]] = {}
    for path in sorted(base.glob("*.feature")):
        title, feature_is_open, tags = path.stem, False, set()
        built = total = 0
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line.startswith("@"):
                tags.update(line.split())
                continue
            if not line or line.startswith("#"):
                continue
            if line.startswith("Feature:"):
                title = line[len("Feature:") :].strip()
                feature_is_open = "@wip" in tags
            elif line.startswith("Scenario:"):
                total += 1
                built += not feature_is_open and "@wip" not in tags
            tags = set()
        counts[title] = (built, total)
    return counts


def _check_scenario_counts(phases: list[Any], base: Path) -> list[str]:
    phase = next((item for item in phases if item["number"] == SCENARIO_PHASE), None)
    if phase is None:
        return []
    counts = _scenario_counts(base)
    shown = {
        item["title"]: (item["built"], item["total"]) for item in phase["features"]
    }
    errors: list[str] = []
    for title, (built, total) in counts.items():
        if shown.get(title) != (built, total):
            value = "{}/{} scenarios".format(*shown[title]) if title in shown else "nothing"
            errors.append(
                f"{ROADMAP_PAGE_PATH}: feature {title} shows {value}, "
                f"{FEATURES_PATH} has {built}/{total}"
            )
    for title in sorted(set(shown) - set(counts)):
        errors.append(
            f"{ROADMAP_PAGE_PATH}: feature {title} is not in {FEATURES_PATH}"
        )
    built = sum(count[0] for count in counts.values())
    total = sum(count[1] for count in counts.values())
    meters = [
        f"{item['built']}/{item['total']}"
        for item in phase.get("meters", [])
        if item["label"] == SCENARIO_METER
    ]
    if meters != [f"{built}/{total}"]:
        errors.append(
            f"{ROADMAP_PAGE_PATH}: {SCENARIO_METER} shows "
            f"{', '.join(meters) or 'nothing'}, {FEATURES_PATH} has {built}/{total}"
        )
    return errors


def _validate_roadmap_page(root: Path) -> list[str]:
    roadmap, page = root / ROADMAP_PATH, root / ROADMAP_PAGE_PATH
    if not roadmap.exists():
        return []
    if not page.exists():
        return [f"{ROADMAP_PAGE_PATH}: missing, {ROADMAP_PATH} exists"]
    data, errors = _load_roadmap_data(page)
    if errors:
        return errors
    content = roadmap.read_text(encoding="utf-8")
    rows, row_errors = _roadmap_rows(content)
    solid, dotted, arrow_errors = _roadmap_arrows(content)
    return [
        *row_errors,
        *arrow_errors,
        *_check_phases(data["phases"], rows),
        *_check_dependencies(data["phases"], rows, solid, dotted),
        *_check_current_phase(data, content),
        *_check_scenario_counts(data["phases"], root / FEATURES_PATH),
    ]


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
