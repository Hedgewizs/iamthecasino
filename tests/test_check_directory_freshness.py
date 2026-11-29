import contextlib
import copy
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import check_directory_freshness as checker  # noqa: E402


def base_data():
    return {
        "schema_version": "1.0.0",
        "currency": "USD",
        "stale_days": 180,
        "regions": [
            {"id": "las-vegas-strip", "label": "Las Vegas Strip"},
            {"id": "downtown", "label": "Downtown"},
            {"id": "vegas-locals", "label": "Vegas Locals"},
            {"id": "cruise-ships", "label": "Cruise Ships"},
            {"id": "regional", "label": "Regional"},
        ],
        "categories": [
            {"id": "vp", "label": "Video Poker"},
            {"id": "bj", "label": "Blackjack"},
            {"id": "craps", "label": "Craps"},
            {"id": "roulette", "label": "Roulette"},
            {"id": "slots", "label": "Slots"},
        ],
        "tiers": [
            {"id": "good", "criteria": "one option"},
            {"id": "better", "criteria": "one advantage category"},
            {"id": "best", "criteria": "two advantage categories"},
        ],
        "leads": [],
        "properties": [
            {
                "id": "test-casino",
                "name": "Test Casino",
                "region_id": "las-vegas-strip",
                "verification": {
                    "status": "source_checked",
                    "last_verified": "2026-11-29",
                    "method": "Official operator page reviewed, not a floor inspection.",
                    "evidence": [
                        {
                            "label": "Official page",
                            "url": "https://example.com/official",
                            "checked": "2026-11-29",
                        }
                    ],
                },
                "options": [
                    {
                        "game": "Blackjack",
                        "min_bet_usd": 10,
                        "categories": ["bj"],
                        "evidence_url": "https://example.com/official",
                    }
                ],
            }
        ],
    }


class FreshnessTests(unittest.TestCase):
    def test_valid_fresh_data_has_no_errors(self):
        data = base_data()
        errors, warnings = checker.validate_data(data, checker._parse_date("2026-11-29"))
        self.assertEqual(errors, [])
        self.assertEqual(warnings, [])
        rows = checker.freshness_rows(data, checker._parse_date("2026-11-29"), 180)
        self.assertEqual(rows[0]["status"], "fresh")
        self.assertEqual(rows[0]["age_days"], 0)

    def test_stale_record(self):
        data = base_data()
        data["properties"][0]["verification"]["last_verified"] = "2025-01-01"
        data["properties"][0]["verification"]["evidence"][0]["checked"] = "2025-01-01"
        errors, _ = checker.validate_data(data, checker._parse_date("2026-11-29"))
        self.assertEqual(errors, [])
        rows = checker.freshness_rows(data, checker._parse_date("2026-11-29"), 180)
        self.assertEqual(rows[0]["status"], "stale")
        self.assertGreater(rows[0]["age_days"], 180)

    def test_unknown_record(self):
        data = base_data()
        data["properties"][0]["verification"] = {
            "status": "unknown",
            "last_verified": None,
            "evidence": [],
        }
        errors, _ = checker.validate_data(data, checker._parse_date("2026-11-29"))
        self.assertEqual(errors, [])
        rows = checker.freshness_rows(data, checker._parse_date("2026-11-29"), 180)
        self.assertEqual(rows[0]["status"], "unknown")

    def test_invalid_region(self):
        data = base_data()
        data["properties"][0]["region_id"] = "mars"
        errors, _ = checker.validate_data(data, checker._parse_date("2026-11-29"))
        self.assertTrue(any("not a known region" in error for error in errors))

    def test_duplicate_property_id(self):
        data = base_data()
        data["properties"].append(copy.deepcopy(data["properties"][0]))
        errors, _ = checker.validate_data(data, checker._parse_date("2026-11-29"))
        self.assertTrue(any("Duplicate property id" in error for error in errors))

    def test_unknown_category(self):
        data = base_data()
        data["properties"][0]["options"][0]["categories"] = ["not-a-category"]
        errors, _ = checker.validate_data(data, checker._parse_date("2026-11-29"))
        self.assertTrue(any("unknown category" in error for error in errors))

    def test_invalid_min_bet(self):
        data = base_data()
        data["properties"][0]["options"][0]["min_bet_usd"] = -1
        errors, _ = checker.validate_data(data, checker._parse_date("2026-11-29"))
        self.assertTrue(any("non-negative number or null" in error for error in errors))

    def test_source_checked_requires_evidence(self):
        data = base_data()
        data["properties"][0]["verification"]["evidence"] = []
        errors, _ = checker.validate_data(data, checker._parse_date("2026-11-29"))
        self.assertTrue(any("non-empty list" in error for error in errors))

    def test_evidence_date_must_match_last_verified(self):
        data = base_data()
        data["properties"][0]["verification"]["evidence"][0]["checked"] = "2026-11-28"
        errors, _ = checker.validate_data(data, checker._parse_date("2026-11-29"))
        self.assertTrue(any("does not match last_verified" in error for error in errors))

    def test_future_date_is_rejected(self):
        data = base_data()
        data["properties"][0]["verification"]["last_verified"] = "2027-01-01"
        data["properties"][0]["verification"]["evidence"][0]["checked"] = "2027-01-01"
        errors, _ = checker.validate_data(data, checker._parse_date("2026-11-29"))
        self.assertTrue(any("future" in error for error in errors))

    def test_cli_json_and_exit_zero(self):
        data = base_data()
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "casinos.json"
            path.write_text(json.dumps(data), encoding="utf-8")
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = checker.main(["--data", str(path), "--json", "--today", "2026-11-29"])
            self.assertEqual(code, 0)
            report = json.loads(out.getvalue())
            self.assertEqual(report["counts"]["fresh"], 1)
            self.assertEqual(report["counts"]["stale"], 0)
            self.assertEqual(report["counts"]["unknown"], 0)

    def test_cli_fail_on_stale(self):
        data = base_data()
        data["properties"][0]["verification"]["last_verified"] = "2025-01-01"
        data["properties"][0]["verification"]["evidence"][0]["checked"] = "2025-01-01"
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "casinos.json"
            path.write_text(json.dumps(data), encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()):
                code = checker.main(["--data", str(path), "--fail-on-stale", "--today", "2026-11-29"])
            self.assertEqual(code, 1)

    def test_cli_fail_on_unknown(self):
        data = base_data()
        data["properties"][0]["verification"] = {
            "status": "unknown",
            "last_verified": None,
            "evidence": [],
        }
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "casinos.json"
            path.write_text(json.dumps(data), encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()):
                code = checker.main(["--data", str(path), "--fail-on-unknown", "--today", "2026-11-29"])
            self.assertEqual(code, 1)

    def test_script_never_modifies_the_data_file(self):
        data = base_data()
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "casinos.json"
            path.write_text(json.dumps(data), encoding="utf-8")
            before = path.read_bytes()
            with contextlib.redirect_stdout(io.StringIO()):
                checker.main(["--data", str(path), "--json", "--today", "2026-11-29"])
            after = path.read_bytes()
            self.assertEqual(before, after)

    def test_invalid_json_exits_two(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "casinos.json"
            path.write_text("{not json", encoding="utf-8")
            err = io.StringIO()
            with contextlib.redirect_stderr(err):
                code = checker.main(["--data", str(path), "--today", "2026-11-29"])
            self.assertEqual(code, 2)
            self.assertIn("Could not read", err.getvalue())


if __name__ == "__main__":
    unittest.main()
