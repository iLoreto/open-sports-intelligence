import unittest
from scripts.ufcstats_html_import import extract, detail_link

CAPTURE = "2026-01-01T00:00:00Z"
FIGHT = "https://ufcstats.com/fight-details/aaaaaaaaaaaaaaaa"
FIGHTER = "https://ufcstats.com/fighter-details/bbbbbbbbbbbbbbbb"

# Synthetic fixtures: no real scraped HTML or fighter statistics.
PERSON = """
<div class="b-fight-details__person">
  <i class="b-fight-details__person-status">{status}</i>
  <h3 class="b-fight-details__person-name"><a href="/fighter-details/{id}">{name}</a></h3>
</div>
"""
TABLE = """
<table class="b-fight-details__table">
<thead><tr><th>Fighter</th><th>Sig. str.</th><th>TD</th></tr></thead>
<tbody><tr data-link="/fight-details/aaaaaaaaaaaaaaaa">
<td><p>Alpha One</p><p>Beta Two</p></td>
<td><p>10 of 20</p><p>0 of 0</p></td>
<td><p>---</p><p>0 of 1</p></td></tr></tbody></table>
"""
FIGHT_HTML = (PERSON.format(status="W", id="b"*16, name="Alpha One")
              + PERSON.format(status="L", id="c"*16, name="Beta Two")
              + '<i class="b-fight-details__text-item_first">Method: Decision</i>' + TABLE)
FIGHTER_HTML = """
<h1><span class="b-content__title-highlight">Alpha One</span>
<span class="b-content__title-record">Record: 10-2-0</span></h1>
<ul><li class="b-list__box-list-item"><i class="b-list__box-item-title">Height:</i> 5' 10"</li>
<li class="b-list__box-list-item"><i class="b-list__box-item-title">SLpM:</i> 3.25</li>
<li class="b-list__box-list-item"><i class="b-list__box-item-title">Reach:</i> --</li></ul>
<table><thead><tr><th>Opponent</th></tr></thead><tbody>
<tr data-link="/fight-details/aaaaaaaaaaaaaaaa"><td><a href="https://www.ufcstats.com/fighter-details/cccccccccccccccc">Beta Two</a></td></tr>
</tbody></table>
"""


class ImportTests(unittest.TestCase):
    def test_fight_pairs_and_missing_values(self):
        d = extract(FIGHT_HTML.encode(), FIGHT, CAPTURE)
        self.assertEqual([f["name"] for f in d["fighters"]], ["Alpha One", "Beta Two"])
        self.assertEqual(d["statisticalTables"][0][1]["cells"][1]["values"], ["10 of 20", "0 of 0"])
        self.assertEqual(d["statisticalTables"][0][1]["cells"][2]["values"], ["---", "0 of 1"])
        self.assertEqual(d["resultFields"], ["Method: Decision"])
        self.assertTrue(d["statisticsAvailable"])
        self.assertEqual(len(d["sha256"]), 64)

    def test_profile_and_history_links(self):
        d = extract(FIGHTER_HTML.encode(), FIGHTER, CAPTURE)
        self.assertEqual(d["fullName"], "Alpha One")
        self.assertEqual(d["profileFields"]["SLpM"], "3.25")
        self.assertEqual(d["profileFields"]["Reach"], "--")
        self.assertIn("aaaaaaaaaaaaaaaa", str(d["historyTables"]))

    def test_challenge_and_unknown_layout(self):
        for html in ("<h1>Checking your browser…</h1>", "<h1>Unrelated site</h1>"):
            with self.assertRaises(ValueError):
                extract(html.encode(), FIGHT, CAPTURE)

    def test_source_validation(self):
        for url in ("https://ufcstats.com.evil.test/fight-details/"+"a"*16,
                    "https://ufcstats.com@evil.test/fight-details/"+"a"*16,
                    "https://ufcstats.com:123/fight-details/"+"a"*16,
                    "https://ufcstats.com/fight-details/invalid"):
            self.assertIsNone(detail_link(url))
        self.assertEqual(detail_link("/fighter-details/"+"b"*16)["id"], "b"*16)

    def test_pending_fight_no_tables(self):
        html = PERSON.format(status="", id="b"*16, name="Alpha One") + PERSON.format(status="", id="c"*16, name="Beta Two")
        d = extract(html.encode(), FIGHT, CAPTURE)
        self.assertFalse(d["statisticsAvailable"])
        self.assertEqual(d["statisticalTables"], [])

    def test_limits_and_capture(self):
        with self.assertRaises(ValueError):
            extract(b"x"*(2*1024*1024+1), FIGHT, CAPTURE)
        with self.assertRaises(ValueError):
            extract(FIGHT_HTML.encode(), FIGHT, "2999-01-01T00:00:00Z")


if __name__ == "__main__":
    unittest.main()
