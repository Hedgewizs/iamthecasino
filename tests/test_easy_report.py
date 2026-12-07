import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class SiteHomeTests(unittest.TestCase):
    def test_every_hub_page_has_a_visible_text_home_link_at_the_top(self):
        paths = subprocess.check_output(['git', 'ls-files', '*.html'], cwd=ROOT, text=True).splitlines()
        for path in paths:
            with self.subTest(page=path):
                html = (ROOT / path).read_text()
                self.assertRegex(html, r'<a\b[^>]*class="home-button"[^>]*>\s*(?:Home|首頁)\s*</a>')
                target = '/tw/' if path.startswith('tw/') else '/'
                self.assertIn(f'class="home-button" href="{target}"', html)
