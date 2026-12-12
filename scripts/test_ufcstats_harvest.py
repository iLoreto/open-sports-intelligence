import json
import sqlite3
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from scripts.ufcstats_harvest import direct_get, event_fights, harvest, source_url, validated_sql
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
                            "synthetic test only", fetch=fetch, pause=lambda _: None)
        self.assertEqual(len(calls), 4)
        self.assertEqual(len(snapshots), 3)
        with sqlite3.connect(":memory:") as db:
            db.executescript(validated_sql(snapshots))
            rows = db.execute("SELECT kind, provider_id, payload FROM ufcstats_snapshots").fetchall()
            self.assertEqual(len(rows), 3)
            for kind, provider_id, payload in rows:
                self.assertEqual(json.loads(payload)["source"], source_url(kind, provider_id))

    def test_missing_permission_prevents_network(self):
        def fetch(*args):
            self.fail("Network called without authorization")
        with self.assertRaisesRegex(ValueError, "authorization"):
            harvest([("fighter", "b"*16)], "", fetch=fetch)

    def test_failure_stops_before_next_fetch(self):
        calls = []
        def fetch(kind, provider_id):
            calls.append(provider_id)
            return b"<h1>Checking your browser</h1>", CAPTURE
        with self.assertRaises(ValueError):
            harvest([("fighter", "b"*16), ("fighter", "c"*16)],
                    "synthetic test only", fetch=fetch, pause=lambda _: None)
        self.assertEqual(calls, ["b"*16])

    def test_reject_untrusted_links(self):
        with self.assertRaises(ValueError):
            event_fights(b'<tr data-link="https://evil.test/fight-details/aaaaaaaaaaaaaaaa"></tr>')
        with self.assertRaises(ValueError):
            source_url("fighter", "../other")

    @patch("scripts.ufcstats_harvest.build_opener")
    def test_403_is_not_retried(self, opener):
        opener.return_value.open.side_effect = HTTPError("https://www.ufcstats.com", 403, "Forbidden", {}, None)
        with self.assertRaisesRegex(ValueError, "HTTP 403"):
            direct_get("fighter", "b"*16)
        self.assertEqual(opener.return_value.open.call_count, 1)


if __name__ == "__main__":
    unittest.main()
