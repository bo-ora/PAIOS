import copy
import json
import tempfile
import unittest
from pathlib import Path

from scripts.validate_repository import validate_repository


REPOSITORY = Path(__file__).resolve().parents[1]

ROADMAP = """# Roadmap

- Current phase: **Phase 9 — Side**, pulled ahead.

```mermaid
flowchart LR
    P0["Phase 0<br/>Base -- first<br/>COMPLETED"]
    P1["Phase 1<br/>Next<br/>COMPLETED"]
    P2["Phase 2<br/>Later<br/>PROVISIONAL"]
    P3["Phase 3<br/>Last<br/>PROVISIONAL"]
    P9["Phase 9<br/>Side<br/>IN PROGRESS"]

    P0 --> P1 --> P9
    P0 --> P9
    P0 --> P2
    P1 -.-> P2
    P2 -.-> P3
```

## Phase Table

| Phase | State | Depends on | Exit criteria |
| --- | --- | --- | --- |
| **0 — Base** | `completed` | None | x |
| **1 — Next** (with a note) | `completed` (gated) | Phase 0 (its store) | x |
| **2 — Later** | `provisional` | Phase 0; informed by real Phase 0–1 workflows | x |
| **3 — Last** | `provisional` | Validated needs from Phase 2 | x |
| **9 — Side** | `in-progress` | Phases 0–1 | Phase 4 `x` |

## State Definitions

| State | Meaning |
| --- | --- |
| `completed` | x |
"""

FEATURE = """Feature: Memory

  Scenario: One
    Given x

  @wip
  # not built
  Scenario: Two
    Given x

  Scenario: Three
    Given x
"""


def phase(number: int, title: str, status: str, **changes: object) -> dict:
    return {
        "id": f"P{number}",
        "number": number,
        "title": title,
        "status": status,
        "value": "x",
        "dependsOn": [],
        "informedBy": [],
        "built": ["x"],
        "left": ["x", {"text": "x", "owner": True}],
        "done": ["x"],
        "links": [{"label": "x", "href": "x.md"}],
        **changes,
    }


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
        (self.root / "tests/assistant").mkdir(parents=True)
        self.write("docs/ROADMAP.md", ROADMAP)
        self.write("tests/assistant/memory.feature", FEATURE)
        self.data = {
            "goal": "x",
            "currentPhase": "P9",
            "phases": [
                phase(0, "Base", "completed"),
                phase(1, "Next", "completed", dependsOn=["P0"]),
                phase(2, "Later", "provisional", dependsOn=["P0"], informedBy=["P1"]),
                phase(3, "Last", "provisional", informedBy=["P2"]),
                phase(
                    9,
                    "Side",
                    "in-progress",
                    dependsOn=["P0", "P1"],
                    features=[{"title": "Memory", "built": 2, "total": 3}],
                    meters=[{"label": "Scenarios passing", "built": 2, "total": 3}],
                ),
            ],
        }

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def write(self, path: str, content: str) -> None:
        (self.root / path).write_text(content, encoding="utf-8")

    def change_roadmap(self, before: str, after: str) -> None:
        self.assertEqual(ROADMAP.count(before), 1)
        self.write("docs/ROADMAP.md", ROADMAP.replace(before, after))

    def errors(self) -> list:
        self.write("docs/roadmap.html", page_with(self.data))
        return validate_repository(self.root, tracked_files=[])

    def test_matching_page_has_no_errors(self) -> None:
        self.assertEqual(self.errors(), [])

    def test_real_files_agree(self) -> None:
        self.assertTrue((REPOSITORY / "docs/roadmap.html").exists())
        self.assertEqual(validate_repository(REPOSITORY, tracked_files=[]), [])

    # Phases, statuses, titles, current phase

    def test_wrong_status_names_phase_and_both_values(self) -> None:
        self.data["phases"][4]["status"] = "completed"

        self.assertEqual(
            self.errors(),
            [
                "docs/roadmap.html: Phase 9 status is completed, "
                "docs/ROADMAP.md says in-progress"
            ],
        )

    def test_wrong_title_names_phase_and_both_values(self) -> None:
        self.data["phases"][1]["title"] = "Other"

        self.assertEqual(
            self.errors(),
            ["docs/roadmap.html: Phase 1 title is Other, docs/ROADMAP.md says Next"],
        )

    def test_missing_phase_is_reported(self) -> None:
        del self.data["phases"][3]

        self.assertIn(
            "docs/roadmap.html: Phase 3 is missing, "
            "docs/ROADMAP.md lists it as provisional",
            self.errors(),
        )

    def test_phase_unknown_to_the_roadmap_is_reported(self) -> None:
        self.data["phases"].append(phase(4, "Extra", "provisional"))

        self.assertEqual(
            self.errors(),
            [
                "docs/roadmap.html: Phase 4 is listed as provisional, "
                "docs/ROADMAP.md does not have it"
            ],
        )

    def test_repeated_phase_is_reported(self) -> None:
        self.data["phases"].append(copy.deepcopy(self.data["phases"][0]))

        self.assertEqual(
            self.errors(), ["docs/roadmap.html: Phase 0 is listed more than once"]
        )

    def test_unreadable_table_row_is_reported(self) -> None:
        self.change_roadmap("| **3 — Last** | `provisional` |", "| **3 — Last** | later |")

        self.assertIn(
            "docs/ROADMAP.md: cannot read the phase table row of Phase 3", self.errors()
        )

    def test_current_phase_must_match_the_roadmap(self) -> None:
        self.data["currentPhase"] = "P1"

        self.assertEqual(
            self.errors(),
            [
                "docs/roadmap.html: currentPhase is Phase 1, "
                "docs/ROADMAP.md says Phase 9"
            ],
        )

    def test_missing_current_phase_line_is_reported(self) -> None:
        self.change_roadmap("- Current phase: **Phase 9 — Side**, pulled ahead.", "")

        self.assertEqual(
            self.errors(), ["docs/ROADMAP.md: missing the Current phase line"]
        )

    # Dependencies: table, diagram, page

    def test_page_dependency_must_match_the_table(self) -> None:
        self.data["phases"][4]["dependsOn"] = ["P1"]

        self.assertEqual(
            self.errors(),
            [
                "docs/roadmap.html: Phase 9 depends on Phase 1, "
                "the docs/ROADMAP.md table says Phase 0, Phase 1"
            ],
        )

    def test_soft_dependency_is_not_a_hard_one(self) -> None:
        self.data["phases"][2]["dependsOn"] = ["P0", "P1"]

        self.assertEqual(
            self.errors(),
            [
                "docs/roadmap.html: Phase 2 depends on Phase 0, Phase 1, "
                "the docs/ROADMAP.md table says Phase 0"
            ],
        )

    def test_solid_diagram_arrow_must_match_the_table(self) -> None:
        self.change_roadmap("    P0 --> P9\n", "")

        self.assertEqual(
            self.errors(),
            [
                "docs/ROADMAP.md: Phase 9 has solid diagram arrows from Phase 1, "
                "the table says Phase 0, Phase 1"
            ],
        )

    def test_dotted_diagram_arrow_must_match_the_page(self) -> None:
        self.change_roadmap("    P2 -.-> P3\n", "")

        self.assertEqual(
            self.errors(),
            [
                "docs/roadmap.html: Phase 3 is informed by Phase 2, "
                "the dotted docs/ROADMAP.md diagram arrows say nothing"
            ],
        )

    def test_unreadable_diagram_arrow_is_reported(self) -> None:
        for line in (
            "P0 -->|then| P1",
            "P0 & P1 --> P2",
            "P0 ==> P1",
            "P0 --- P1",
            "P0 -- then --> P1",
            "P0 -. maybe .-> P1",
            "P0 --> Px",
            "P0 -->",
        ):
            with self.subTest(line=line):
                self.change_roadmap("P2 -.-> P3\n", f"P2 -.-> P3\n    {line}\n")
                self.assertEqual(
                    self.errors(),
                    [f"docs/ROADMAP.md: cannot read the diagram arrow: {line}"],
                )

    def test_circular_order_is_reported(self) -> None:
        self.change_roadmap("P2 -.-> P3\n", "P2 -.-> P3\n    P3 -.-> P2\n")
        self.data["phases"][2]["informedBy"] = ["P1", "P3"]

        self.assertEqual(
            self.errors(),
            ["docs/roadmap.html: phases wait for each other: Phase 2, Phase 3"],
        )

    # Scenario counts

    def test_wrong_feature_count_is_reported(self) -> None:
        self.data["phases"][4]["features"][0]["built"] = 3

        self.assertEqual(
            self.errors(),
            [
                "docs/roadmap.html: feature Memory shows 3/3 scenarios, "
                "tests/assistant has 2/3"
            ],
        )

    def test_wrong_scenario_meter_is_reported(self) -> None:
        self.data["phases"][4]["meters"][0]["total"] = 4

        self.assertEqual(
            self.errors(),
            [
                "docs/roadmap.html: Scenarios passing shows 2/4, "
                "tests/assistant has 2/3"
            ],
        )

    def test_missing_scenario_meter_is_reported(self) -> None:
        self.data["phases"][4]["meters"] = []

        self.assertEqual(
            self.errors(),
            [
                "docs/roadmap.html: Scenarios passing shows nothing, "
                "tests/assistant has 2/3"
            ],
        )

    def test_unlisted_and_unknown_features_are_reported(self) -> None:
        self.data["phases"][4]["features"][0]["title"] = "Other"

        self.assertEqual(
            self.errors(),
            [
                "docs/roadmap.html: feature Memory shows nothing, "
                "tests/assistant has 2/3",
                "docs/roadmap.html: feature Other is not in tests/assistant",
            ],
        )

    def test_wip_tag_on_a_feature_covers_its_scenarios(self) -> None:
        self.write("tests/assistant/memory.feature", "@wip\n" + FEATURE)
        side = self.data["phases"][4]
        side["features"][0]["built"] = side["meters"][0]["built"] = 0

        self.assertEqual(self.errors(), [])

    # Shape of the data

    def test_every_field_the_page_reads_is_required(self) -> None:
        for field in list(self.data["phases"][4]):
            if field == "meters":
                continue
            with self.subTest(field=field):
                saved = self.data["phases"][4].pop(field)
                errors = self.errors()
                self.data["phases"][4][field] = saved
                self.assertEqual(len(errors), 1)
                self.assertIn(f"phases[4].{field}", errors[0])
        del self.data["goal"]
        self.assertEqual(
            self.errors(), ["docs/roadmap.html: roadmap-data: goal must be text"]
        )

    def test_wrong_types_are_reported_without_a_crash(self) -> None:
        cases = [
            ("currentPhase", None, ["P9"]),
            ("currentPhase", None, "P7"),
            ("phases", None, {"P0": {}}),
            ("phases", None, []),
            ("phases[0]", None, "P0"),
            ("id", 0, ["P0"]),
            ("number", 0, [9]),
            ("number", 0, True),
            ("title", 0, None),
            ("dependsOn", 1, "P0"),
            ("dependsOn", 1, [["P0"]]),
            ("dependsOn", 1, ["P7"]),
            ("informedBy", 1, [{}]),
            ("built", 0, [1]),
            ("left", 0, [{"owner": True}]),
            ("left", 0, [{"text": "x", "owner": "yes"}]),
            ("links", 0, ["x.md"]),
            ("links", 0, [{"label": "x"}]),
            ("features", 4, [{"title": "Memory", "built": "2", "total": 3}]),
            ("meters", 4, {}),
        ]
        original = copy.deepcopy(self.data)
        for field, index, value in cases:
            with self.subTest(field=field, value=value):
                self.data = copy.deepcopy(original)
                if field == "phases[0]":
                    self.data["phases"][0] = value
                elif index is None:
                    self.data[field] = value
                else:
                    self.data["phases"][index][field] = value
                errors = self.errors()
                self.assertTrue(errors)
                self.assertIn(field, errors[0])

    def test_unreadable_data_is_reported(self) -> None:
        cases = {
            "<p>no data</p>": "missing roadmap-data block",
            page_with({}).replace("{}", "{not-json"): "invalid JSON",
            page_with([]): "roadmap-data must be an object",
        }
        for content, expected in cases.items():
            with self.subTest(expected=expected):
                self.write("docs/roadmap.html", content)
                errors = validate_repository(self.root, tracked_files=[])
                self.assertEqual(len(errors), 1)
                self.assertIn(expected, errors[0])

    def test_missing_page_is_reported(self) -> None:
        self.assertEqual(
            validate_repository(self.root, tracked_files=[]),
            ["docs/roadmap.html: missing, docs/ROADMAP.md exists"],
        )


if __name__ == "__main__":
    unittest.main()
