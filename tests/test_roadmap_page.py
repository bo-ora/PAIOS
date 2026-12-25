import json
import tempfile
import unittest
from pathlib import Path

from scripts.validate_repository import validate_repository


REPOSITORY = Path(__file__).resolve().parents[1]

ROADMAP = """# Roadmap

```mermaid
flowchart LR
    P0["Phase 0<br/>Base<br/>COMPLETED"]
    P1["Phase 1<br/>Next<br/>APPROVED"]
    P2["Phase 2<br/>Side<br/>IN PROGRESS"]

    P0 --> P1
    P0 --> P2
```

## Phase Table

| Phase | State | User value |
| --- | --- | --- |
| **0 — Base** | `completed` | x |
| **1 — Next** (with a note) | `approved` (impl-gated) | x |
| **2 — Side** | `in-progress` | x |

## State Definitions

| State | Meaning |
| --- | --- |
| `completed` | x |
"""


def page_with(data: object) -> str:
    return (
        '<!doctype html>\n<script type="application/json" id="roadmap-data">\n'
        f"{json.dumps(data)}\n</script>\n<script>const x = 1;</script>\n"
    )


class RoadmapPageTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        (self.root / "docs").mkdir()
        (self.root / "docs/ROADMAP.md").write_text(ROADMAP, encoding="utf-8")
        self.data = {
            "currentPhase": "P2",
            "phases": [
                {"id": "P0", "number": 0, "status": "completed", "dependsOn": []},
                {"id": "P1", "number": 1, "status": "approved", "dependsOn": ["P0"]},
                {"id": "P2", "number": 2, "status": "in-progress", "dependsOn": ["P0"]},
            ],
        }

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def errors(self) -> list:
        (self.root / "docs/roadmap.html").write_text(
            page_with(self.data), encoding="utf-8"
        )
        return validate_repository(self.root, tracked_files=[])

    def test_matching_page_has_no_errors(self) -> None:
        self.assertEqual(self.errors(), [])

    def test_wrong_status_names_phase_and_both_values(self) -> None:
        self.data["phases"][2]["status"] = "completed"

        self.assertEqual(
            self.errors(),
            [
                "docs/roadmap.html: Phase 2 status is completed, "
                "docs/ROADMAP.md says in-progress"
            ],
        )

    def test_missing_phase_is_reported(self) -> None:
        del self.data["phases"][1]

        self.assertEqual(
            self.errors(),
            [
                "docs/roadmap.html: Phase 1 is missing, "
                "docs/ROADMAP.md lists it as approved"
            ],
        )

    def test_phase_unknown_to_the_roadmap_is_reported(self) -> None:
        self.data["phases"].append(
            {"id": "P3", "number": 3, "status": "provisional", "dependsOn": []}
        )

        self.assertEqual(
            self.errors(),
            [
                "docs/roadmap.html: Phase 3 is listed as provisional, "
                "docs/ROADMAP.md does not have it"
            ],
        )

    def test_wrong_dependency_names_phase_and_both_values(self) -> None:
        self.data["phases"][2]["dependsOn"] = ["P1"]

        self.assertEqual(
            self.errors(),
            [
                "docs/roadmap.html: Phase 2 depends on Phase 1, "
                "docs/ROADMAP.md says Phase 0"
            ],
        )

    def test_missing_dependency_is_reported(self) -> None:
        self.data["phases"][1]["dependsOn"] = []

        self.assertEqual(
            self.errors(),
            [
                "docs/roadmap.html: Phase 1 depends on nothing, "
                "docs/ROADMAP.md says Phase 0"
            ],
        )

    def test_chained_arrows_are_read_as_separate_dependencies(self) -> None:
        chained = ROADMAP.replace(
            "    P0 --> P1\n    P0 --> P2\n", "    P0 --> P1 --> P2\n"
        )
        (self.root / "docs/ROADMAP.md").write_text(chained, encoding="utf-8")
        self.data["phases"][2]["dependsOn"] = ["P1"]

        self.assertEqual(self.errors(), [])

    def test_repeated_phase_is_reported(self) -> None:
        self.data["phases"].append(dict(self.data["phases"][0]))

        self.assertEqual(
            self.errors(), ["docs/roadmap.html: Phase 0 is listed more than once"]
        )

    def test_unknown_current_phase_is_reported(self) -> None:
        self.data["currentPhase"] = "P7"

        self.assertEqual(
            self.errors(), ["docs/roadmap.html: currentPhase P7 is not a listed phase"]
        )

    def test_unreadable_data_is_reported(self) -> None:
        page = self.root / "docs/roadmap.html"
        cases = {
            "<p>no data</p>": "missing roadmap-data block",
            page_with({}).replace("{}", "{not-json"): "invalid JSON",
            page_with({"phases": [{"id": "P0"}]}): "malformed",
            page_with([]): "malformed",
        }
        for content, expected in cases.items():
            with self.subTest(expected=expected):
                page.write_text(content, encoding="utf-8")
                errors = validate_repository(self.root, tracked_files=[])
                self.assertEqual(len(errors), 1)
                self.assertIn(expected, errors[0])

    def test_missing_page_is_reported(self) -> None:
        self.assertEqual(
            validate_repository(self.root, tracked_files=[]),
            ["docs/roadmap.html: missing, docs/ROADMAP.md exists"],
        )

    def test_real_files_agree(self) -> None:
        self.assertTrue((REPOSITORY / "docs/roadmap.html").exists())
        self.assertEqual(validate_repository(REPOSITORY, tracked_files=[]), [])


if __name__ == "__main__":
    unittest.main()
