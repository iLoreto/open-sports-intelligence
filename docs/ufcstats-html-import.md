# UFCStats HTML import — #139

This offline prototype separates acquisition from parsing. No HTTP fetch, browser automation, script execution, scheduled harvester, or production MCP integration is enabled.

## Source inspection (2026-12-12)
- https://ufcstats.com/statistics/fighters and https://ufcstats.com/statistics/events/completed?page=all returned a JavaScript browser-verification page in the research runtime, not the statistics.
- https://ufcstats.com/fighter-details/07225ba28ae309b6 (Charles Oliveira, linked by https://www.fightingstats.com/fighters/charles-oliveira) returned the same verification page.
- UFC.com athlete profiles use a first-name/last-name slug (e.g. https://www.ufc.com/athlete/charles-oliveira); UFCStats uses opaque 16-hex identifiers. Historical third-party parser source describes event and fight link structures and paired per-fighter cells: https://github.com/fanghuiz/ufc-stats-crawler/blob/master/ufcStats/spiders/spider.py. These are design references, not current verified DOM fixtures.
- UFC published terms https://www.ufc.com/terms restrict automated collection. Public viewing does not establish permission to automate acquisition or redistribute data. #123 remains open. No challenge circumvention or automatic retrieval is implemented.

## Local use with an authorized rendered HTML capture

```sh
python scripts/ufcstats_html_import.py fighter.html \
  --source https://ufcstats.com/fighter-details/07225ba28ae309b6 \
  --captured-at ACTUAL_UTC_ISO_TIMESTAMP
python -m unittest scripts.test_ufcstats_html_import -v
```

For a completed bout, pass its actual fight-details URL and corresponding HTML. Capture only content you have permission to process. The importer does not independently verify the caller-supplied URL or capture timestamp against the network. The timestamp must be UTC and not in the future.

Output: source, supplied capture time, import time, SHA-256, stable provider ID, profile display labels, career history tables, or fight athlete identities, result labels and statistical table rows with paired cell values in display order. Missing placeholders are preserved (not inferred zeros), links are parsed only for UFCStats detail IDs and never fetched. HTML is capped at 2 MiB; challenge/unknown layouts are rejected. A fight without statistics remains explicitly unavailable.

## Follow-up gate

Validate against permission-cleared real captures of fighter, completed fight with round tables, and scheduled fight; current fixtures are synthetic. Verify table/round headers and fighter order before normalizing significant/total strike, takedown, control, knockdown and submission metrics. Resolve ESPN/UFCStats identity mapping using full name plus corroborating profile attributes, never guessed slugs. Save provenance and sample completeness; current profile values are not point-in-time history. Source rights and acquisition review under #123 before enabling ingestion or publishing. No change to PR #186 or #187, current Worker or MCP.
