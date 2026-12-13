import json
import sqlite3
import unittest
from unittest.mock import MagicMock

from scripts.ufcstats_harvest import BrowserAcquirer, event_fights, harvest, source_url, validated_sql
from scripts.test_ufcstats_html_import import CAPTURE, FIGHT_HTML, FIGHTER_HTML


class HarvestTests(unittest.TestCase):
    def test_event_to_fight_to_fighters_to_sql(self):
        event = '<table><tr data-link="/fight-details/' + 'a'*16 + '"><td>Fight</td></tr></table>'
        pages = {("event", "d"*16): event, ("fight", "a"*16): FIGHT_HTML,
                 ("fighter", "b"*16): FIGHTER_HTML,
                 ("fighter", "c"*16): FIGHTER_HTML.replace("Alpha One", "Beta Two")}
        calls = []
        def fetch(kind, provider_id):
            calls.append((kind, provider_id))
            return pages[(kind, provider_id)].encode(), CAPTURE
        snapshots = harvest([("event", "d"*16), ("fight", "a"*16)],
                            fetch=fetch, pause=lambda _: None)
        self.assertEqual(len(calls), 4)
        self.assertEqual(len(snapshots), 3)
        with sqlite3.connect(":memory:") as db:
            db.executescript(validated_sql(snapshots))
            rows = db.execute("SELECT kind, provider_id, payload FROM ufcstats_snapshots").fetchall()
            self.assertEqual(len(rows), 3)
            for kind, provider_id, payload in rows:
                self.assertEqual(json.loads(payload)["source"], source_url(kind, provider_id))

    def test_empty_seeds_prevent_network(self):
        def fetch(*args):
            self.fail("Network called without a valid seed")
        with self.assertRaisesRegex(ValueError, "request count"):
            harvest([], fetch=fetch)

    def test_public_fighter_without_placeholder_reference(self):
        snapshots = harvest([("fighter", "b"*16)],
                            fetch=lambda *_: (FIGHTER_HTML.encode(), CAPTURE))
        self.assertEqual(snapshots[0]["fullName"], "Alpha One")

    def test_failure_stops_before_next_fetch(self):
        calls = []
        def fetch(kind, provider_id):
            calls.append(provider_id)
            return b"<h1>Checking your browser</h1>", CAPTURE
        with self.assertRaises(ValueError):
            harvest([("fighter", "b"*16), ("fighter", "c"*16)],
                    fetch=fetch, pause=lambda _: None)
        self.assertEqual(calls, ["b"*16])

    def test_reject_untrusted_links(self):
        with self.assertRaises(ValueError):
            event_fights(b'<tr data-link="https://evil.test/fight-details/aaaaaaaaaaaaaaaa"></tr>')
        with self.assertRaises(ValueError):
            source_url("fighter", "../other")

    def test_403_is_not_retried(self):
        browser = BrowserAcquirer()
        browser.context = MagicMock()
        page = browser.context.new_page.return_value
        page.goto.return_value.status = 403
        with self.assertRaisesRegex(ValueError, "HTTP 403"):
            browser("fighter", "b"*16)
        page.goto.assert_called_once()
        page.locator.assert_not_called()
        page.close.assert_called_once()

    def test_browser_executes_normal_javascript_and_reads_rendered_dom(self):
        source = source_url("fighter", "b"*16)
        # Local fixture supplied through Playwright routing, no live site traffic.
        fixture = "<html><body><script>document.body.insertAdjacentHTML('beforeend', " + json.dumps(FIGHTER_HTML) + ");</script></body></html>"
        with BrowserAcquirer() as browser:
            browser.context.route(source, lambda route: route.fulfill(
                status=200, content_type="text/html", body=fixture))
            snapshots = harvest([("fighter", "b"*16)], 
                                fetch=browser, pause=lambda _: None)
            self.assertEqual(snapshots[0]["fullName"], "Alpha One")
            self.assertEqual(snapshots[0]["normalizedMetrics"]["significantStrikesLandedPerMinute"]["value"], 3.25)
            self.assertEqual(len(snapshots), 1)


if __name__ == "__main__":
    unittest.main()
