"""Browser verification for the offline advantage-play hub and PNG proof card.

Serves the repository over localhost, registers the hub service worker, reloads
while offline, and downloads the Comp-EV proof card. The card must be a real
1200x675 PNG produced entirely in the browser: no network request, no backend.

Run from the repository root:

    python3 -m unittest tests.test_hub_offline_png -v

Set DIRECTORY_BROWSER_HEADLESS=0 to watch the run. The test is read-only: it
never writes to the repository and never uploads anything.
"""

import functools
import http.server
import os
import socketserver
import struct
import threading
import unittest
from pathlib import Path

try:
    from playwright.sync_api import sync_playwright
except ImportError as exc:  # pragma: no cover - environment guard
    raise unittest.SkipTest("Playwright is not installed") from exc

ROOT = Path(__file__).resolve().parent.parent
HUB = "/articles/casino/advantage-plays.html"


class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):  # noqa: D401 - silence the access log
        pass


class _ThreadedServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class HubOfflinePngTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        handler = functools.partial(_QuietHandler, directory=str(ROOT))
        cls.server = _ThreadedServer(("127.0.0.1", 0), handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = "http://127.0.0.1:%d" % cls.server.server_address[1]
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
        self.context = self.browser.new_context(accept_downloads=True)
        self.page = self.context.new_page()

    def tearDown(self):
        self.context.close()

    def test_offline_hub_exports_real_1200x675_png(self):
        posts = []
        self.page.on(
            "request",
            lambda req: posts.append(req.url)
            if req.method == "POST" and req.url.startswith(self.base + "/")
            else None,
        )

        self.page.goto(self.base + HUB, wait_until="domcontentloaded")
        self.page.wait_for_function(
            "() => navigator.serviceWorker && navigator.serviceWorker.ready.then(() => true)",
            timeout=20000,
        )
        # Reload once so the active worker controls this page.
        self.page.reload(wait_until="domcontentloaded")
        self.page.wait_for_function("() => !!navigator.serviceWorker.controller", timeout=20000)

        self.context.set_offline(True)
        try:
            self.page.reload(wait_until="domcontentloaded")
            self.page.wait_for_selector("#comp-ev-bridge", timeout=15000)
            self.assertTrue(self.page.locator("#comp-ev-bridge").is_visible())
            self.assertEqual(self.page.locator(".deep-link-proof").count(), 1)

            self.page.fill("#comp-coinin", "50000")
            self.page.fill("#comp-value", "1200")
            self.page.wait_for_timeout(200)

            with self.page.expect_download(timeout=15000) as download_info:
                self.page.locator(".deep-link-proof").click()
            download = download_info.value
            self.assertEqual(download.suggested_filename, "comp-ev-proof-50000.png")

            raw = Path(download.path()).read_bytes()
            self.assertEqual(raw[:8], b"\x89PNG\r\n\x1a\n")
            width, height = struct.unpack(">II", raw[16:24])
            self.assertEqual((width, height), (1200, 675))
            self.assertGreater(len(raw), 10000)
            self.assertIn(
                "1200\u00d7675",
                self.page.locator("#comp-ev-bridge .deep-link-status").inner_text(),
            )
        finally:
            self.context.set_offline(False)

        # The PNG was built locally; nothing was uploaded to this site.
        self.assertEqual(posts, [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
