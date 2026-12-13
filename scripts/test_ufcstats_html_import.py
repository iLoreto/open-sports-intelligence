import unittest
import json
import sqlite3
from pathlib import Path
from scripts.ufcstats_html_import import extract, detail_link, d1_snapshot_sql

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


    def test_normalized_career_metrics_units_and_missing(self):
        html = FIGHTER_HTML.replace('</ul>', '''
<li class="b-list__box-list-item"><i class="b-list__box-item-title">Str. Acc.:</i> 52%</li>
<li class="b-list__box-list-item"><i class="b-list__box-item-title">SApM:</i> 0</li>
<li class="b-list__box-list-item"><i class="b-list__box-item-title">TD Avg.:</i> 2.75</li>
<li class="b-list__box-list-item"><i class="b-list__box-item-title">TD Def.:</i> 101%</li>
<li class="b-list__box-list-item"><i class="b-list__box-item-title">Sub. Avg.:</i> ---</li>
</ul>''')
        d = extract(html.encode(), FIGHTER, CAPTURE)
        m = d["normalizedMetrics"]
        self.assertEqual(d["normalizationVersion"], "ufcstats-offline-v1")
        self.assertEqual(m["significantStrikesLandedPerMinute"]["value"], 3.25)
        self.assertEqual(m["significantStrikeAccuracy"]["value"], 52.0)
        self.assertEqual(m["significantStrikeAccuracy"]["unit"], "percent")
        self.assertEqual(m["significantStrikesAbsorbedPerMinute"]["value"], 0.0)
        self.assertEqual(m["takedownsPer15Minutes"]["unit"], "per_15_minutes")
        self.assertEqual(m["takedownDefense"]["missingReason"], "invalid_display")
        self.assertIsNone(m["takedownDefense"]["value"])
        self.assertEqual(m["submissionAttemptsPer15Minutes"]["missingReason"], "not_reported")
        self.assertIsNone(m["significantStrikeDefense"]["value"])

    def test_live_strike_defense_label_punctuation(self):
        for label in ("Str. Def:", "Str. Def.:"):
            html = FIGHTER_HTML.replace("</ul>", '<li class="b-list__box-list-item"><i class="b-list__box-item-title">' + label + '</i> 54%</li></ul>')
            d = extract(html.encode(), FIGHTER, CAPTURE)
            self.assertEqual(d["normalizedMetrics"]["significantStrikeDefense"]["value"], 54.0)
        html = FIGHTER_HTML.replace("</ul>", '<li class="b-list__box-list-item"><i class="b-list__box-item-title">Str. Def:</i> 54%</li><li class="b-list__box-list-item"><i class="b-list__box-item-title">Str. Def.:</i> 55%</li></ul>')
        with self.assertRaisesRegex(ValueError, "Conflicting profile metric"):
            extract(html.encode(), FIGHTER, CAPTURE)

    def test_normalized_paired_metrics_unclassified_not_total(self):
        d = extract(FIGHT_HTML.encode(), FIGHT, CAPTURE)
        r = d["normalizedStatistics"]["rows"][0]
        self.assertEqual(r["scope"], "unclassified")
        self.assertIsNone(r["round"])
        a, b = r["fighters"]
        self.assertEqual(a["id"], "b"*16)
        self.assertEqual(b["id"], "c"*16)
        self.assertEqual(a["metrics"]["significantStrikes"]["value"], {"landed": 10, "attempted": 20})
        self.assertEqual(b["metrics"]["significantStrikes"]["value"], {"landed": 0, "attempted": 0})
        self.assertIsNone(a["metrics"]["takedowns"]["value"])
        self.assertEqual(b["metrics"]["takedowns"]["value"], {"landed": 0, "attempted": 1})

    def test_explicit_round_reversed_order_and_control_seconds(self):
        table = '''<table class="b-fight-details__table"><tr>
<th>Fighter</th><th>Round</th><th>Ctrl</th><th>KD</th><th>Sig. str.</th></tr>
<tr><td><p>Beta Two</p><p>Alpha One</p></td><td>Round 2</td>
<td><p>1:15</p><p>0:00</p></td><td><p>0</p><p>1</p></td>
<td><p>5 of 4</p><p>2 of 8</p></td></tr></table>'''
        d = extract(FIGHT_HTML.replace(TABLE, table).encode(), FIGHT, CAPTURE)
        r = d["normalizedStatistics"]["rows"][0]
        self.assertEqual((r["scope"], r["round"]), ("round", 2))
        a, b = r["fighters"]
        self.assertEqual(a["id"], "c"*16)
        self.assertEqual(a["metrics"]["controlTime"]["value"], 75)
        self.assertEqual(b["metrics"]["controlTime"]["value"], 0)
        self.assertEqual(b["metrics"]["knockdowns"]["value"], 1)
        self.assertIsNone(a["metrics"]["significantStrikes"]["value"])
        self.assertEqual(a["metrics"]["significantStrikes"]["missingReason"], "invalid_display")

    def test_live_round_separator_and_duplicate_td_headers(self):
        table = """<table class="b-fight-details__table">
<tr><th>Fighter</th><th>Sig. str</th><th>Td %</th><th>Td %</th></tr>
<tr><td><p>Alpha One</p><p>Beta Two</p></td><td><p>10 of 20</p><p>5 of 10</p></td><td><p>1 of 2</p><p>0 of 1</p></td><td><p>50%</p><p>0%</p></td></tr>
<tr><th colspan="4">Round 1</th></tr>
<tr><td><p>Alpha One</p><p>Beta Two</p></td><td><p>6 of 12</p><p>3 of 6</p></td><td><p>1 of 1</p><p>0 of 0</p></td><td><p>100%</p><p>---</p></td></tr>
<tr><th colspan="4">Round 2</th></tr>
<tr><td><p>Beta Two</p><p>Alpha One</p></td><td><p>2 of 4</p><p>4 of 8</p></td><td><p>0 of 1</p><p>0 of 1</p></td><td><p>0%</p><p>0%</p></td></tr>
</table>"""
        d = extract(FIGHT_HTML.replace(TABLE, table).encode(), FIGHT, CAPTURE)
        rows = d["normalizedStatistics"]["rows"]
        self.assertEqual(d["normalizedStatistics"]["rejectedRows"], [])
        self.assertEqual([(r["scope"], r["round"]) for r in rows], [("unclassified", None), ("round", 1), ("round", 2)])
        self.assertEqual(rows[1]["fighters"][0]["metrics"]["takedowns"]["value"], {"landed": 1, "attempted": 1})
        self.assertEqual(rows[1]["fighters"][0]["metrics"]["takedownAccuracy"]["value"], 100)
        self.assertEqual(rows[2]["fighters"][0]["id"], "c"*16)
        ambiguous = table.replace("<p>50%</p><p>0%</p>", "<p>1 of 2</p><p>0 of 1</p>")
        result = extract(FIGHT_HTML.replace(TABLE, ambiguous).encode(), FIGHT, CAPTURE)
        self.assertEqual(len(result["normalizedStatistics"]["rejectedRows"]), 1)

    def test_reject_ambiguous_row_instead_of_assigning_to_fighter(self):
        for html in (FIGHT_HTML.replace('<p>Beta Two</p>', '<p>Different Fighter</p>'),
                     FIGHT_HTML.replace('<p>10 of 20</p><p>0 of 0</p>', '<p>10 of 20</p>'),
                     FIGHT_HTML.replace('<th>TD</th>', '<th>Sig. str.</th>')):
            d = extract(html.encode(), FIGHT, CAPTURE)
            self.assertEqual(d["normalizedStatistics"]["rows"], [])
            self.assertEqual(len(d["normalizedStatistics"]["rejectedRows"]), 1)

    def test_no_round_statistics_for_scheduled_fight(self):
        html = PERSON.format(status="", id="b"*16, name="Alpha One") + PERSON.format(status="", id="c"*16, name="Beta Two")
        d = extract(html.encode(), FIGHT, CAPTURE)
        self.assertEqual(d["normalizedStatistics"], {"rows": [], "rejectedRows": []})


    def test_d1_export_roundtrip_and_immutable_timestamp(self):
        html = FIGHTER_HTML.replace("Alpha One", "O'Brien")
        data = extract(html.encode(), FIGHTER, CAPTURE)
        sql = d1_snapshot_sql(data)
        with sqlite3.connect(":memory:") as db:
            migration = Path(__file__).resolve().parents[1] / "apps/web/migrations/0003_ufcstats_snapshots.sql"
            db.executescript(migration.read_text())
            db.execute(sql)
            row = db.execute("SELECT kind, provider_id, captured_at, snapshot_sha256, payload FROM ufcstats_snapshots").fetchone()
            self.assertEqual(row[:4], ("fighter", "b"*16, "2026-01-01T00:00:00.000Z", data["sha256"]))
            p = json.loads(row[4])
            self.assertEqual(p["fullName"], "O'Brien")
            self.assertEqual(p["normalizedMetrics"], data["normalizedMetrics"])
            self.assertNotIn("historyTables", p)
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute(sql)
            fight = extract(FIGHT_HTML.encode(), FIGHT, CAPTURE)
            db.execute(d1_snapshot_sql(fight))
            self.assertEqual(db.execute("SELECT count(*) FROM ufcstats_snapshots").fetchone()[0], 2)
            p = json.loads(db.execute("SELECT payload FROM ufcstats_snapshots WHERE kind='fight'").fetchone()[0])
            self.assertEqual(p["normalizedStatistics"], fight["normalizedStatistics"])
            self.assertNotIn("statisticalTables", p)

    def test_d1_export_rejects_insecure_source_and_oversize(self):
        d = extract(FIGHTER_HTML.encode(), FIGHTER, CAPTURE)
        with self.assertRaises(ValueError):
            d1_snapshot_sql({**d, "source": FIGHTER.replace("https://", "http://")})
        with self.assertRaises(ValueError):
            d1_snapshot_sql({**d, "profileFields": {"x": "a"*61441}})
        with self.assertRaises(ValueError):
            d1_snapshot_sql({**d, "capturedAt": "2026-01-01T00:00:00.123456Z"})


if __name__ == "__main__":
    unittest.main()
