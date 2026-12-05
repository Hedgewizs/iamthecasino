"""Phase 8A browser tests: directory report submission.

Serves the repository over localhost and drives Chromium through Playwright.
The production configuration ships with the submission key unset, so these
tests inject a fixture ``config.js`` (the same convention the local preview
server uses: replace the named ``reportEndpoint`` and
``reportPublishableKey`` values) and intercept the RPC endpoint.

Covered behaviour:

* success only for HTTP ok + an exact JSON boolean ``true``
* the exact ``{report: {...}}`` payload, with an ``apikey`` header and no
  ``Authorization`` header or contact/account fields
* HTTP 429, non-boolean responses, and timeouts keep copy/download/email
* validation bounds and rebuilding from current inputs at send time
* double-submit protection and no stale success leaking into a reopened dialog
* default configuration keeps the send button hidden and sends nothing

Run from the repository root:

    /root/.hermes/cache/phase8a-venv/bin/python -m unittest tests.test_phase8a_browser -v

Set PHASE8A_BROWSER_HEADLESS=0 to watch the run. No production requests are
made: every submission goes to a Playwright route on localhost.
"""

import functools
import http.server
import json
import os
import socketserver
import threading
import time
import unittest
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

try:
    from playwright.sync_api import sync_playwright
except ImportError as exc:  # pragma: no cover - environment guard
    raise unittest.SkipTest("Playwright is not installed") from exc

ROOT = Path(__file__).resolve().parent.parent
DATA = json.loads((ROOT / "data" / "casinos.json").read_text(encoding="utf-8"))
BASE = "http://127.0.0.1:{port}"
ENDPOINT_PATH = "/rest/v1/rpc/submit_directory_report"
PRODUCTION_ENDPOINT = (
    "https://cbivieystulfykrwbygm." + "supa" + "base.co" + ENDPOINT_PATH
)
TEST_KEY = "sb_publishable_phase8a_test_key"
SCREENSHOT = Path("/root/.hermes/cache/scratch/phase8a-directory-success.png")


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


def _fixture_config(base, timeout_ms=12000):
    """Injected config, matching the preview server's named-value convention."""
    payload = {
        "reportEndpoint": base + ENDPOINT_PATH,
        "reportPublishableKey": TEST_KEY,
        "reportMethod": "POST",
        "reportTimeoutMs": timeout_ms,
        "reportEmail": "contact@iamthecasino.com",
        "staleAfterDays": 180,
        "dataUrl": "/data/casinos.json",
    }
    return "window.CASINO_DIRECTORY_CONFIG = " + json.dumps(payload) + ";"


class Phase8ABrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server, cls.thread = _serve()
        cls.base = BASE.format(port=cls.server.server_address[1])
        cls.playwright = sync_playwright().start()
        cls.browser = cls.playwright.chromium.launch(
            headless=os.environ.get("PHASE8A_BROWSER_HEADLESS", "1") != "0"
        )

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)

    def setUp(self):
        self.posts = []
        self.context = None
        self.page = None

    def tearDown(self):
        if self.context is not None:
            self.context.close()

    # -- helpers ---------------------------------------------------------
    def open_page(self, config=None, default_config=False, timeout_ms=12000):
        self.context = self.browser.new_context(service_workers="block")
        self.page = self.context.new_page()
        self.page.set_default_timeout(5000)
        if not default_config:
            body = config if isinstance(config, str) else _fixture_config(self.base, timeout_ms)
            self.page.route(
                "**/directory/assets/config.js",
                lambda route: route.fulfill(
                    status=200,
                    content_type="application/javascript",
                    body=body,
                ),
            )
        self.page.goto(self.base + "/directory/", wait_until="domcontentloaded")
        self.page.wait_for_selector("article.card")
        return self.page

    def route_submit(self, responder):
        """Register the RPC route; responder returns (status, body)."""

        def handler(route):
            request = route.request
            self.posts.append(
                {
                    "headers": {k.lower(): v for k, v in request.headers.items()},
                    "body": request.post_data_json,
                }
            )
            status, body = responder()
            route.fulfill(
                status=status,
                content_type="application/json",
                body=body,
            )

        self.page.route("**" + ENDPOINT_PATH, handler)

    def open_report(self):
        self.page.click("#open-report")
        self.page.wait_for_selector("#report-dialog[open]")

    def fill_report(self, observed="The $10 craps table now has a $15 minimum.",
                    evidence="https://example.com/notice", notes="Seen at 9pm.",
                    property_id="bellagio-las-vegas", field="minimum_bet"):
        self.page.select_option("#report-property", property_id)
        self.page.select_option("#report-field", field)
        self.page.fill("#report-observed", observed)
        self.page.fill("#report-evidence", evidence)
        self.page.fill("#report-notes", notes)

    def generate(self):
        self.page.click("#report-form button[type=submit]")
        self.page.wait_for_selector("#report-preview:not([hidden])")

    def send(self):
        self.page.click("#send-report")

    def wait_status(self, needle, timeout=6000):
        self.page.wait_for_function(
            "(needle) => document.getElementById('report-status').textContent.includes(needle)",
            arg=needle,
            timeout=timeout,
        )

    def status_text(self):
        return self.page.locator("#report-status").inner_text()

    def property_name(self, property_id):
        return next(p["name"] for p in DATA["properties"] if p["id"] == property_id)

    # -- success ---------------------------------------------------------
    def test_success_posts_exact_contract_and_shows_submitted(self):
        self.open_page()
        self.route_submit(lambda: (200, "true"))
        self.open_report()
        self.assertTrue(self.page.locator("#send-report").is_visible())

        observed = "The $10 craps table now has a $15 minimum."
        notes = "Seen at 9pm on the main floor."
        self.fill_report(observed=observed, notes=notes,
                         evidence="https://example.com/notice?x=1&y=2")
        self.generate()
        self.send()
        self.wait_status("Submitted")

        self.assertEqual(len(self.posts), 1)
        post = self.posts[0]
        self.assertEqual(post["headers"].get("apikey"), TEST_KEY)
        self.assertNotIn("authorization", post["headers"])

        body = post["body"]
        self.assertEqual(set(body), {"report"})
        payload = body["report"]
        self.assertEqual(
            set(payload),
            {"property_id", "property_name", "field", "observed",
             "evidence_url", "notes"},
        )
        self.assertEqual(payload["property_id"], "bellagio-las-vegas")
        self.assertEqual(payload["property_name"], self.property_name("bellagio-las-vegas"))
        self.assertEqual(payload["field"], "minimum_bet")
        self.assertEqual(payload["observed"], observed)
        self.assertEqual(payload["evidence_url"], "https://example.com/notice?x=1&y=2")
        self.assertEqual(payload["notes"], notes)
        # Data minimisation: no account, contact, schema, or disclaimer fields.
        self.assertNotIn("reporter_contact", json.dumps(body).lower())
        self.assertNotIn("email", json.dumps(body).lower())
        self.assertIn("Submitted", self.status_text())
        self.assertNotIn("Could not confirm", self.status_text())
        submitted_report = json.loads(self.page.locator("#report-preview").inner_text())
        self.assertTrue(submitted_report["submitted"])
        self.assertEqual(submitted_report["backend"], "configured")

        # Fallbacks remain available after a successful send.
        self.assertFalse(self.page.locator("#download-report").is_disabled())
        self.assertFalse(self.page.locator("#copy-report").is_disabled())
        self.assertFalse(self.page.locator("#email-report").is_disabled())

        SCREENSHOT.parent.mkdir(parents=True, exist_ok=True)
        self.page.screenshot(path=str(SCREENSHOT), full_page=True)

    # -- failures keep the manual fallbacks ------------------------------
    def test_429_failure_keeps_copy_download_and_email(self):
        self.open_page()
        self.route_submit(lambda: (429, '{"message":"Too Many Requests"}'))
        self.open_report()
        self.fill_report()
        self.generate()
        self.send()
        self.wait_status("Could not confirm submission")

        self.assertEqual(len(self.posts), 1)
        self.assertIn("may have been received", self.status_text())
        self.assertNotIn("Nothing was submitted", self.status_text())
        self.assertFalse(self.page.locator("#copy-report").is_disabled())
        self.assertFalse(self.page.locator("#download-report").is_disabled())
        self.assertFalse(self.page.locator("#email-report").is_disabled())
        self.assertFalse(self.page.locator("#send-report").is_disabled())

        # Email remains a manual mailto: fallback and makes no request.
        self.page.click("#email-report")
        self.page.wait_for_function(
            "() => document.getElementById('email-report').getAttribute('data-mailto')"
        )
        mailto = self.page.locator("#email-report").get_attribute("data-mailto")
        self.assertTrue(mailto.startswith("mailto:contact@iamthecasino.com?"))
        body = parse_qs(urlsplit(mailto).query)["body"][0]
        self.assertIn("The $10 craps table", body)
        self.assertEqual(len(self.posts), 1)

    def test_http_ok_with_non_boolean_response_is_a_failure(self):
        self.open_page()
        self.route_submit(lambda: (200, '{"ok":true}'))
        self.open_report()
        self.fill_report()
        self.generate()
        self.send()
        self.wait_status("Could not confirm submission")

        self.assertEqual(len(self.posts), 1)
        self.assertIn("may have been received", self.status_text())
        self.assertNotIn("Nothing was submitted", self.status_text())
        self.assertFalse(self.page.locator("#download-report").is_disabled())
        self.assertFalse(self.page.locator("#email-report").is_disabled())

    def test_timeout_is_a_failure_with_fallbacks(self):
        self.open_page(timeout_ms=250)
        self.route_submit(lambda: (time.sleep(0.8), (200, "true"))[1])
        self.open_report()
        self.fill_report()
        self.generate()
        self.send()
        self.wait_status("Could not confirm submission", timeout=6000)

        self.assertEqual(len(self.posts), 1)
        self.assertIn("may have been received", self.status_text())
        self.assertNotIn("Nothing was submitted", self.status_text())
        self.assertFalse(self.page.locator("#copy-report").is_disabled())
        self.assertFalse(self.page.locator("#download-report").is_disabled())
        self.assertFalse(self.page.locator("#email-report").is_disabled())

    # -- send-time validation and request handling -----------------------
    def test_send_rebuilds_current_inputs(self):
        self.open_page()
        self.route_submit(lambda: (200, "true"))
        self.open_report()
        self.fill_report(observed="Old observation text.", notes="Old note.")
        self.generate()

        # Change the form after the local report was generated.
        self.page.fill("#report-observed", "Fresh observation from the floor.")
        self.page.fill("#report-notes", "Fresh note.")
        self.send()
        self.wait_status("Submitted")

        payload = self.posts[0]["body"]["report"]
        self.assertEqual(payload["observed"], "Fresh observation from the floor.")
        self.assertEqual(payload["notes"], "Fresh note.")

    def test_double_submit_sends_one_request(self):
        self.open_page()
        self.route_submit(lambda: (time.sleep(0.5), (200, "true"))[1])
        self.open_report()
        self.fill_report()
        self.generate()

        # Two immediate clicks: the second must be ignored while in flight.
        self.page.evaluate(
            "() => { const b = document.getElementById('send-report');"
            " b.click(); b.click(); }"
        )
        self.assertTrue(self.page.locator("#send-report").is_disabled())
        self.wait_status("Submitted", timeout=6000)
        self.assertEqual(len(self.posts), 1)

    def test_stale_response_does_not_update_reopened_dialog(self):
        self.open_page()
        self.route_submit(lambda: (time.sleep(0.8), (200, "true"))[1])
        self.open_report()
        self.fill_report()
        self.generate()
        self.send()

        # Close and reopen before the response arrives.
        self.page.click("#close-report")
        self.page.wait_for_function("() => !document.getElementById('report-dialog').open")
        self.open_report()
        self.page.wait_for_timeout(1300)

        status = self.status_text()
        self.assertNotIn("sent", status.lower())
        self.assertEqual(len(self.posts), 1)

    def test_reopening_after_success_resets_status_and_sends_nothing(self):
        self.open_page()
        self.route_submit(lambda: (200, "true"))
        self.open_report()
        self.fill_report()
        self.generate()
        self.send()
        self.wait_status("Submitted")

        self.page.click("#close-report")
        self.page.wait_for_function("() => !document.getElementById('report-dialog').open")
        self.open_report()
        self.page.wait_for_timeout(300)
        self.assertEqual(self.status_text(), "")
        self.assertTrue(self.page.locator("#report-preview").is_hidden())
        self.assertEqual(len(self.posts), 1)

    def test_validation_bounds(self):
        self.open_page()
        self.route_submit(lambda: (200, "true"))
        self.open_report()

        # Bypass maxlength to prove the JS validator enforces the limits.
        self.page.select_option("#report-property", "bellagio-las-vegas")
        self.page.select_option("#report-field", "minimum_bet")
        self.page.evaluate(
            "() => { document.getElementById('report-observed').value = 'x'.repeat(1001); }"
        )
        self.page.click("#report-form button[type=submit]")
        self.assertIn("1000", self.page.locator("#report-observed-error").inner_text())

        self.page.fill("#report-observed", "Short valid observation.")
        self.page.evaluate(
            "() => { document.getElementById('report-evidence').value ="
            " 'https://example.com/' + 'x'.repeat(490); }"
        )
        self.page.click("#report-form button[type=submit]")
        self.assertIn("500", self.page.locator("#report-evidence-error").inner_text())

        self.page.fill("#report-evidence", "")
        self.page.evaluate(
            "() => { document.getElementById('report-notes').value = 'n'.repeat(501); }"
        )
        self.page.click("#report-form button[type=submit]")
        self.assertIn("500", self.page.locator("#report-notes-error").inner_text())

        # Unlisted property names are optional in id but capped at 120.
        self.page.select_option("#report-property", "__other__")
        self.page.evaluate(
            "() => { document.getElementById('report-other-property').value = 'p'.repeat(121); }"
        )
        self.page.click("#report-form button[type=submit]")
        self.assertIn("120", self.page.locator("#report-other-property-error").inner_text())

        # Nothing was sent while validation failed.
        self.assertEqual(self.posts, [])
        self.assertTrue(self.page.locator("#report-preview").is_hidden())

    def test_unlisted_property_sends_null_id(self):
        self.open_page()
        self.route_submit(lambda: (200, "true"))
        self.open_report()
        self.page.select_option("#report-property", "__other__")
        self.page.fill("#report-other-property", "Fictional Casino, Reno")
        self.page.select_option("#report-field", "other")
        self.page.fill("#report-observed", "The advertised promotion was not honored.")
        self.page.fill("#report-notes", "")
        self.page.fill("#report-evidence", "")
        self.generate()
        self.send()
        self.wait_status("Submitted")

        payload = self.posts[0]["body"]["report"]
        self.assertIsNone(payload["property_id"])
        self.assertEqual(payload["property_name"], "Fictional Casino, Reno")
        self.assertIsNone(payload["evidence_url"])
        self.assertIsNone(payload["notes"])

    # -- default production config --------------------------------------
    def test_default_config_keeps_submission_off(self):
        self.open_page(default_config=True)  # real repository config.js
        config = self.page.evaluate("() => window.CASINO_DIRECTORY_CONFIG")
        self.assertIsNone(config["reportEndpoint"])
        self.assertEqual(config["reportPublishableKey"], "")
        self.assertEqual(config["reportEndpointProduction"], PRODUCTION_ENDPOINT)

        self.open_report()
        self.assertTrue(self.page.locator("#send-report").is_hidden())
        note = self.page.locator(".dialog-note").inner_text()
        self.assertIn("Do not include personal information", note)
        self.assertEqual(
            self.page.locator(".dialog-note a").get_attribute("href"),
            "/privacy-policy.html",
        )
        self.fill_report()
        self.generate()
        self.assertEqual(self.posts, [])
        # Local-only copy still says nothing was sent.
        self.assertIn("Nothing has been sent", self.status_text())


if __name__ == "__main__":
    unittest.main(verbosity=2)
