import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_PATH = ROOT / "data" / "casinos.json"
DIRECTORY = ROOT / "directory"

EXPECTED_REGIONS = [
    "Las Vegas Strip",
    "Downtown",
    "Vegas Locals",
    "Cruise Ships",
    "Regional",
]
EXPECTED_CATEGORIES = [
    "Video Poker ≥99%",
    "3:2 Blackjack",
    "3-4-5× Craps",
    "Single-Zero Roulette",
    "Persistent-State AP Slots",
]


class DirectoryDataTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data = json.loads(DATA_PATH.read_text(encoding="utf-8"))

    def test_exact_five_regions(self):
        labels = [region["label"] for region in self.data["regions"]]
        self.assertEqual(labels, EXPECTED_REGIONS)

    def test_exact_five_categories(self):
        labels = [category["label"] for category in self.data["categories"]]
        self.assertEqual(labels, EXPECTED_CATEGORIES)

    def test_currency_is_usd(self):
        self.assertEqual(self.data["currency"], "USD")

    def test_properties_have_evidence_and_matching_dates(self):
        self.assertGreaterEqual(len(self.data["properties"]), 10)
        for prop in self.data["properties"]:
            verification = prop["verification"]
            self.assertEqual(verification["status"], "source_checked", prop["id"])
            self.assertRegex(verification["last_verified"], r"^\d{4}-\d{2}-\d{2}$")
            self.assertTrue(verification["evidence"], prop["id"])
            for evidence in verification["evidence"]:
                self.assertTrue(evidence["url"].startswith("http"), prop["id"])
                self.assertEqual(evidence["checked"], verification["last_verified"], prop["id"])

    def test_options_are_verified_and_currency_safe(self):
        for prop in self.data["properties"]:
            for option in prop["options"]:
                self.assertIn("game", option)
                self.assertIn("min_bet_usd", option)
                if option["min_bet_usd"] is not None:
                    self.assertIsInstance(option["min_bet_usd"], (int, float))
                    self.assertGreaterEqual(option["min_bet_usd"], 0)
                self.assertTrue(option.get("evidence_url", "").startswith("http"), prop["id"])

    def test_category_ids_are_known(self):
        known = {category["id"] for category in self.data["categories"]}
        for prop in self.data["properties"]:
            for option in prop["options"]:
                for category_id in option.get("categories", []):
                    self.assertIn(category_id, known, prop["id"])

    def test_tiers_and_criteria_are_documented(self):
        tiers = {tier["id"]: tier for tier in self.data["tiers"]}
        self.assertEqual(set(tiers), {"good", "better", "best"})
        for tier in tiers.values():
            self.assertTrue(tier.get("criteria"))

    def test_no_unverified_leads_in_v1(self):
        self.assertEqual(self.data["leads"], [])
        self.assertTrue(self.data["lead_policy"])

    def test_no_commercial_directory_or_vpfree2_mentions(self):
        blobs = [DATA_PATH.read_text(encoding="utf-8")]
        for path in DIRECTORY.rglob("*"):
            if path.is_file():
                blobs.append(path.read_text(encoding="utf-8", errors="ignore"))
        combined = "\n".join(blobs).lower()
        self.assertNotIn("vpfree2", combined)
        self.assertNotIn("vpfree", combined)

    def test_no_workers_or_service_worker_provisioning(self):
        combined = "\n".join(
            path.read_text(encoding="utf-8", errors="ignore")
            for path in DIRECTORY.rglob("*")
            if path.is_file()
        ).lower()
        self.assertNotIn("cloudflare workers", combined)
        self.assertNotIn("service worker", combined)

    def test_no_fictitious_crew_or_mailing_promise(self):
        combined = "\n".join(
            path.read_text(encoding="utf-8", errors="ignore")
            for path in DIRECTORY.rglob("*")
            if path.is_file()
        ).lower()
        self.assertNotIn("join the crew", combined)
        self.assertNotIn("mailing list", combined)
        self.assertNotIn("sign up", combined)
        self.assertNotIn("signup", combined)

    def test_report_config_defaults_to_no_endpoint_and_names_production(self):
        config = (DIRECTORY / "assets" / "config.js").read_text(encoding="utf-8")
        # The shipped site never submits on its own: no endpoint and no key.
        self.assertIn("reportEndpoint: null", config)
        self.assertIn("reportPublishableKey: ''", config)
        # The production endpoint is accurate and ready for preview injection.
        self.assertIn(
            "reportEndpointProduction: 'https://cbivieystulfykrwbygm.supabase.co"
            "/rest/v1/rpc/submit_directory_report'",
            config,
        )
        self.assertNotRegex(config, r"(?i)(api[_-]?key|secret|token|password)\s*[:=]")
        self.assertNotIn("Authorization", config)
        self.assertNotIn("service_role", config)

    def test_filter_controls_exist_and_data_has_exact_labels(self):
        html = (DIRECTORY / "index.html").read_text(encoding="utf-8")
        self.assertIn('id="region-filter"', html)
        self.assertIn('id="category-filter"', html)
        self.assertIn('id="max-min-bet"', html)
        self.assertEqual([r["label"] for r in self.data["regions"]], EXPECTED_REGIONS)
        self.assertEqual([c["label"] for c in self.data["categories"]], EXPECTED_CATEGORIES)


if __name__ == "__main__":
    unittest.main()
