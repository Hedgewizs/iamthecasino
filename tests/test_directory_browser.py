"""Browser verification for the Casino Advantage Play Directory v1.

Serves the repository over localhost (a secure context, so the hub service
worker is allowed to register) and drives a real Chromium instance through
Playwright. The suite covers:

* initial render and exact five-region / five-category controls
* each filter family and a combined filter
* the empty state and its reset path
* local report validation and the no-submission guarantee
* offline reload through the hub service worker

Run from the repository root:

    python3 -m unittest tests.test_directory_browser -v

Set DIRECTORY_BROWSER_HEADLESS=0 to watch the run. The test is read-only: it
never writes to the repository and never sends a report anywhere.
"""

import functools
import http.server
import json
import os
import socketserver
import threading
import unittest
from pathlib import Path

try:
    from playwright.sync_api import sync_playwright
except ImportError as exc:  # pragma: no cover - environment guard
    raise unittest.SkipTest("Playwright is not installed") from exc

ROOT = Path(__file__).resolve().parent.parent
DATA = json.loads((ROOT / "data" / "casinos.json").read_text(encoding="utf-8"))
BASE = "http://127.0.0.1:{port}"


class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):  # noqa: D401 - silence the access log
        pass


class _ThreadedServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def _serve():
    handler = functools.partial(_QuietHandler, directory=str(ROOT))
    server = _ThreadedServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread


class DirectoryBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server, cls.thread = _serve()
        cls.base = BASE.format(port=cls.server.server_address[1])
        cls.playwright = sync_playwright().start()
        cls.browser = cls.playwright.chromium.launch(
            headless=os.environ.get("DIRECTORY_BROWSER_HEADLESS", "1") != "0"
        )

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

    def setUp(self):
        self.context = self.browser.new_context()
        self.page = self.context.new_page()
        self.page.goto(self.base + "/directory/", wait_until="domcontentloaded")
        self.page.wait_for_selector("article.card")

    def tearDown(self):
        self.context.close()

    # -- helpers ---------------------------------------------------------
    def card_names(self):
        return self.page.locator("article.card h2").all_inner_texts()

    def result_count(self):
        return self.page.locator("#result-count").inner_text()

    def property_name(self, property_id):
        return next(p["name"] for p in DATA["properties"] if p["id"] == property_id)

    def select_region(self, value):
        self.page.select_option("#region-filter", value)
        self.page.wait_for_timeout(50)

    def select_category(self, value):
        self.page.select_option("#category-filter", value)
        self.page.wait_for_timeout(50)

    def set_max_min(self, value):
        self.page.fill("#max-min-bet", str(value))
        self.page.wait_for_timeout(50)

    # -- rendering -------------------------------------------------------
    def test_initial_render_and_exact_filter_controls(self):
        self.assertEqual(len(self.card_names()), len(DATA["properties"]))
        self.assertIn("11 properties", self.result_count())

        regions = self.page.locator("#region-filter option").all_inner_texts()
        categories = self.page.locator("#category-filter option").all_inner_texts()
        self.assertEqual(regions[0], "All five regions")
        self.assertEqual(categories[0], "All categories")
        self.assertEqual(
            regions[1:],
            [r["label"] for r in DATA["regions"]],
        )
        self.assertEqual(
            categories[1:],
            [c["label"] for c in DATA["categories"]],
        )
        self.assertEqual(len(regions) - 1, 5)
        self.assertEqual(len(categories) - 1, 5)

        # Tier criteria are visible and each tier card states its rule.
        self.page.click(".tier-explainer summary")
        tier_cards = self.page.locator("#tier-grid .tier-card")
        self.assertEqual(tier_cards.count(), 3)
        self.assertTrue(tier_cards.first.is_visible())
        tier_text = " ".join(tier_cards.all_text_contents())
        for tier in DATA["tiers"]:
            self.assertIn(tier["label"], tier_text)
            self.assertIn(tier["criteria"], tier_text)

        # Accessibility spot checks.
        self.assertTrue(self.page.locator("h1").is_visible())
        self.assertEqual(self.page.locator("#result-count").get_attribute("role"), "status")
        self.assertEqual(self.page.locator("#result-count").get_attribute("aria-live"), "polite")
        self.assertEqual(self.page.locator("#filters").get_attribute("role"), "search")

    def test_region_filter(self):
        self.select_region("las-vegas-strip")
        self.assertEqual(sorted(self.card_names()), ["Bellagio", "Caesars Palace"])
        self.assertIn("2 properties", self.result_count())
        badges = self.page.locator("article.card .badge.region").all_inner_texts()
        self.assertTrue(all(b.lower() == "las vegas strip" for b in badges))

    def test_category_filter(self):
        self.select_category("craps-3-4-5")
        self.assertEqual(
            sorted(self.card_names()),
            sorted([self.property_name("caesars-palace-las-vegas"),
                    self.property_name("red-rock-vegas-locals"),
                    self.property_name("green-valley-ranch-vegas-locals")]),
        )
        self.assertIn("3 properties", self.result_count())
        self.assertEqual(self.page.locator("article.card .cat").count(), 3)

    def test_max_min_bet_excludes_unknown(self):
        self.set_max_min(5)
        names = sorted(self.card_names())
        self.assertEqual(
            names,
            sorted([self.property_name("golden-nugget-downtown"),
                    self.property_name("red-rock-vegas-locals"),
                    self.property_name("ncl-casinos-at-sea-cruise")]),
        )
        # Bellagio has only unknown minimums and must be excluded entirely.
        self.assertNotIn("Bellagio", names)
        self.assertIn("3 properties", self.result_count())

    def test_combined_region_category_and_max_min(self):
        self.select_region("vegas-locals")
        self.select_category("craps-3-4-5")
        self.set_max_min(5)
        self.assertEqual(sorted(self.card_names()), [self.property_name("red-rock-vegas-locals")])
        self.assertIn("1 property", self.result_count())

    def test_empty_state_and_clear(self):
        self.select_category("ap-slots")
        self.assertFalse(self.page.locator("#empty-state").is_hidden())
        self.assertEqual(self.page.locator("article.card").count(), 0)
        self.assertIn("No property is claimed in v1", self.page.locator("#empty-copy").inner_text())
        self.assertIn("Category: Persistent-State AP Slots", self.page.locator("#empty-filters").inner_text())

        self.page.click("#empty-clear")
        self.page.wait_for_selector("article.card")
        self.assertEqual(len(self.card_names()), len(DATA["properties"]))
        self.assertTrue(self.page.locator("#empty-state").is_hidden())
        self.assertEqual(self.page.input_value("#category-filter"), "")

    def test_accessibility_basics(self):
        self.assertEqual(self.page.locator("html").get_attribute("lang"), "en")
        self.assertTrue(self.page.title().startswith("Casino Advantage Play Directory"))
        self.assertEqual(self.page.locator("main#main").count(), 1)
        duplicates = self.page.evaluate(
            """() => {
                const seen = new Set(), dupes = [];
                document.querySelectorAll('[id]').forEach(el => {
                    if (seen.has(el.id)) dupes.push(el.id); else seen.add(el.id);
                });
                return dupes;
            }"""
        )
        self.assertEqual(duplicates, [])

        # Skip link exists and becomes visible on keyboard focus.
        skip = self.page.locator("a.skip-link")
        self.assertEqual(skip.get_attribute("href"), "#main")
        skip.focus()
        self.assertTrue(skip.is_visible())

        # Every form control has an associated label.
        unlabeled = self.page.evaluate(
            """() => Array.from(document.querySelectorAll('input, select, textarea'))
                .filter(el => el.type !== 'hidden')
                .filter(el => !el.labels || el.labels.length === 0)
                .map(el => el.id || el.name || el.tagName)"""
        )
        self.assertEqual(unlabeled, [])

        # Every button has an accessible name.
        unnamed = self.page.evaluate(
            """() => Array.from(document.querySelectorAll('button'))
                .filter(el => !(el.innerText || '').trim() && !el.getAttribute('aria-label'))
                .map(el => el.id || el.className)"""
        )
        self.assertEqual(unnamed, [])

        # The dialog opens on the property field and restores focus on close.
        self.page.click("#open-report")
        focused = self.page.evaluate("() => document.activeElement && document.activeElement.id")
        self.assertEqual(focused, "report-property")
        self.page.click("#close-report")
        focused = self.page.evaluate("() => document.activeElement && document.activeElement.id")
        self.assertEqual(focused, "open-report")

    # -- report dialog ---------------------------------------------------
    def test_report_validation_and_no_submission(self):
        posts = []
        self.page.on("request", lambda req: posts.append(req.url) if req.method == "POST" else None)

        self.page.click("#open-report")
        self.assertTrue(self.page.locator("#report-dialog").is_visible())
        self.assertEqual(self.page.locator("#report-dialog").get_attribute("aria-labelledby"), "report-title")
        self.assertTrue(self.page.locator("#send-report").is_hidden())

        # Empty submit surfaces inline errors and creates no report.
        self.page.click("#report-form button[type=submit]")
        self.assertTrue(self.page.locator("#report-property-error").is_visible())
        self.assertIn("Choose a property", self.page.locator("#report-property-error").inner_text())
        self.assertIn("Choose what changed", self.page.locator("#report-field-error").inner_text())
        self.assertIn("at least 3 characters", self.page.locator("#report-observed-error").inner_text())
        self.assertTrue(self.page.locator("#report-preview").is_hidden())

        # Invalid evidence URL is rejected.
        self.page.select_option("#report-property", "bellagio-las-vegas")
        self.page.select_option("#report-field", "minimum_bet")
        self.page.fill("#report-observed", "The craps minimum moved to $15.")
        self.page.fill("#report-evidence", "not-a-url")
        self.page.click("#report-form button[type=submit]")
        self.assertIn("must start with http", self.page.locator("#report-evidence-error").inner_text())
        self.assertTrue(self.page.locator("#report-preview").is_hidden())

        # Valid report: local JSON only, explicitly not submitted.
        self.page.fill("#report-evidence", "https://example.com/notice")
        self.page.click("#report-form button[type=submit]")
        self.page.wait_for_selector("#report-preview:not([hidden])")
        report = json.loads(self.page.locator("#report-preview").inner_text())
        self.assertEqual(report["report_schema"], "casino-directory-report/1.0")
        self.assertFalse(report["submitted"])
        self.assertIsNone(report["backend"])
        self.assertIsNone(report["reporter_contact"])
        self.assertEqual(report["property"]["id"], "bellagio-las-vegas")
        self.assertEqual(report["field"], "minimum_bet")
        self.assertIn("Not submitted", report["disclaimer"])
        self.assertIn("Nothing has been sent", self.page.locator("#report-status").inner_text())
        self.assertEqual(posts, [])

        # Close returns focus to the opener and no request left the page.
        self.page.click("#close-report")
        self.assertFalse(self.page.locator("#report-dialog").is_visible())
        self.assertEqual(posts, [])

    def test_tier_badges_match_supported_categories(self):
        """Good/Better/Best is only shown when the input data supports it."""
        expected = {}
        for prop in DATA["properties"]:
            cats = set()
            for option in prop["options"]:
                cats.update(option.get("categories") or [])
            expected[prop["id"]] = "Best" if len(cats) >= 2 else "Better" if len(cats) == 1 else "Good"
        for prop_id, tier in expected.items():
            card = self.page.locator('article.card[data-property-id="%s"]' % prop_id)
            self.assertIn(tier.lower(), [b.lower() for b in card.locator(".badge").all_inner_texts()])

    def test_stale_and_unknown_labels_are_explicit(self):
        """A stale or unknown verification date is labelled, never silently refreshed."""
        fixture = json.loads(json.dumps(DATA))
        for prop in fixture["properties"]:
            if prop["id"] == "bellagio-las-vegas":
                prop["verification"]["last_verified"] = "2020-01-01"
                for item in prop["verification"]["evidence"]:
                    item["checked"] = "2020-01-01"
            if prop["id"] == "caesars-palace-las-vegas":
                prop["verification"].pop("last_verified", None)
                for item in prop["verification"]["evidence"]:
                    item["checked"] = None
        context = self.browser.new_context(service_workers="block")
        try:
            page = context.new_page()
            page.route(
                "**/data/casinos.json",
                lambda route: route.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps(fixture),
                ),
            )
            page.goto(self.base + "/directory/", wait_until="domcontentloaded")
            page.wait_for_selector("article.card")
            stale = page.locator('article.card[data-property-id="bellagio-las-vegas"]')
            unknown = page.locator('article.card[data-property-id="caesars-palace-las-vegas"]')
            self.assertIn("stale · 2020-01-01", [b.lower() for b in stale.locator(".badge").all_inner_texts()])
            self.assertIn("date unknown", [b.lower() for b in unknown.locator(".badge").all_inner_texts()])
            self.assertIn("Re-check before relying on it", stale.locator(".verify-line").inner_text())
            self.assertIn("No source-check date", unknown.locator(".verify-line").inner_text())
            stale.locator(".evidence summary").click()
            unknown.locator(".evidence summary").click()
            self.assertIn("2020-01-01", stale.locator(".evidence").inner_text())
            self.assertIn("unknown", unknown.locator(".evidence").inner_text())
        finally:
            context.close()

    def test_report_download_and_copy(self):
        self.context.grant_permissions(["clipboard-read", "clipboard-write"])
        self.page.click("#open-report")
        self.page.select_option("#report-property", "golden-nugget-downtown")
        self.page.select_option("#report-field", "table_rules")
        self.page.fill("#report-observed", "The 3:2 blackjack table now pays 6:5.")
        self.page.click("#report-form button[type=submit]")
        self.page.wait_for_selector("#report-preview:not([hidden])")

        with self.page.expect_download() as download_info:
            self.page.click("#download-report")
        download = download_info.value
        self.assertTrue(download.suggested_filename.startswith("casino-directory-report-"))
        self.assertTrue(download.suggested_filename.endswith(".json"))
        path = download.path()
        report = json.loads(Path(path).read_text(encoding="utf-8"))
        self.assertFalse(report["submitted"])
        self.assertEqual(report["property"]["id"], "golden-nugget-downtown")

        self.page.click("#copy-report")
        self.page.wait_for_function(
            "() => document.getElementById('report-status').textContent.indexOf('Copied') !== -1"
        )
        clip = self.page.evaluate("() => navigator.clipboard.readText()")
        self.assertEqual(json.loads(clip)["report_schema"], "casino-directory-report/1.0")

    def test_mailto_fallback_opens_mail_app_and_never_posts(self):
        """The email fallback is a manual mailto: link with safe encoding."""
        posts = []
        self.page.on("request", lambda req: posts.append(req.url) if req.method == "POST" else None)

        self.page.click("#open-report")
        # The email fallback validates fields before building a mailto: link.
        self.page.click("#email-report")
        self.assertTrue(self.page.locator("#report-property-error").is_visible())
        self.assertIsNone(self.page.locator("#email-report").get_attribute("data-mailto"))

        self.page.select_option("#report-property", "bellagio-las-vegas")
        self.page.select_option("#report-field", "minimum_bet")
        self.page.fill("#report-observed", "The craps minimum moved to $15.")
        self.page.fill("#report-evidence", "https://example.com/notice?utm=1&x=2")
        self.page.click("#report-form button[type=submit]")
        self.page.wait_for_selector("#report-preview:not([hidden])")

        # The report stays local and unsubmitted before the email action.
        report = json.loads(self.page.locator("#report-preview").inner_text())
        self.assertFalse(report["submitted"])
        self.assertIsNone(report["backend"])
        self.assertTrue(self.page.locator("#email-report").is_visible())
        self.assertFalse(self.page.locator("#email-report").is_disabled())

        self.page.click("#email-report")
        self.page.wait_for_function(
            "() => document.getElementById('email-report').getAttribute('data-mailto')"
        )
        mailto = self.page.locator("#email-report").get_attribute("data-mailto")
        self.assertTrue(mailto.startswith("mailto:contact@iamthecasino.com?"))

        # Standard percent-encoding: spaces are %20, not '+', and line breaks are %0A.
        self.assertIn("subject=Casino%20directory%20report", mailto)
        self.assertIn("%0A", mailto)
        self.assertNotIn("+", mailto.split("?", 1)[1])

        from urllib.parse import urlsplit, parse_qs
        query = parse_qs(urlsplit(mailto).query)
        subject = query["subject"][0]
        body = query["body"][0]
        self.assertIn("Casino directory report", subject)
        self.assertIn("Bellagio", subject)
        self.assertIn("The craps minimum moved to $15.", body)
        self.assertIn("https://example.com/notice?utm=1&x=2", body)
        self.assertIn("Submitted: false", body)
        self.assertIn("\"submitted\": false", body)

        # The click only opens a mail client; no HTTP request is made.
        self.assertEqual(posts, [])
        self.assertIn("Nothing is sent", self.page.locator("#report-status").inner_text())
        # JSON export remains available and still unsubmitted.
        self.assertFalse(self.page.locator("#download-report").is_disabled())

    def test_directory_json_download(self):
        with self.page.expect_download() as download_info:
            self.page.click("#download-directory")
        download = download_info.value
        self.assertEqual(download.suggested_filename, "casinos.json")
        payload = json.loads(Path(download.path()).read_text(encoding="utf-8"))
        self.assertEqual(payload["schema_version"], DATA["schema_version"])
        self.assertEqual(len(payload["properties"]), len(DATA["properties"]))

    # -- offline ---------------------------------------------------------
    def test_offline_reload_uses_service_worker(self):
        self.page.wait_for_function(
            "() => navigator.serviceWorker && navigator.serviceWorker.ready.then(() => true)",
            timeout=15000,
        )
        # Reload once so the active worker controls this page.
        self.page.reload(wait_until="domcontentloaded")
        self.page.wait_for_selector("article.card")
        self.page.wait_for_function("() => !!navigator.serviceWorker.controller", timeout=15000)

        self.context.set_offline(True)
        try:
            self.page.reload(wait_until="domcontentloaded")
            self.page.wait_for_selector("article.card", timeout=15000)
            self.assertEqual(len(self.card_names()), len(DATA["properties"]))
            self.assertIn("11 properties", self.result_count())
        finally:
            self.context.set_offline(False)


if __name__ == "__main__":
    unittest.main(verbosity=2)
