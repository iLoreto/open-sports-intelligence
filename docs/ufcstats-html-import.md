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


## Candidate normalized metrics (offline v1)

UFCStats is the intended primary provider for UFC fighter and fight statistics; ESPN is a schedule/result/news supplement, not a silent substitute for missing UFCStats data. On 2026-12-12 at approximately 22:02 UTC, all 16 production ESPN fighter-profile calls for the UFC 335 preliminary card returned HTTP 403, although the card request succeeded. UFCStats fighter/event requests from the research environment again returned a JavaScript verification page. No automated acquisition or challenge bypass is enabled.

The importer retains all prior fields and adds normalizationVersion=ufcstats-offline-v1. Fighter captures add normalizedMetrics for SLpM, SApM, significant strike accuracy/defense, takedown average/accuracy/defense and submission attempts. Units are explicit: per minute, per 15 minutes, or percentage points on 0–100 scale. Each metric includes original display, parsed value, unit and missingReason (null on valid data; not_reported or invalid_display otherwise). Current displayed career rates are not historical pre-fight features.

Fight captures add normalizedStatistics.rows and rejectedRows. Only recognized headers and exactly paired fighter cells with exact names mapped to the page's two distinct fighter IDs are accepted. Rows retain table/row coordinates, explicit round or total marker if present in a Round column, and otherwise scope=unclassified. Significant/total strikes, takedowns and target/position strike counts preserve landed and attempted denominators; KD/submission attempts/reversals are counts, accuracy percentages are 0–100, and control time is seconds. Zero is distinct from missing. Invalid numeric values stay null; mismatched fighter cells, missing headers, duplicate metrics and ambiguous row shape are rejected with reasons. Never sum unclassified rows or treat a table position as proof of round/total meaning. No winner, age, history completeness, or elapsed duration is inferred.

Synthetic tests exercise units, missing and invalid values, reversed fighter order, explicit round markers, and ambiguous rows. Real fighter, completed bout (totals and rounds), and scheduled-page captures remain required for layout validation. Next gate: permission-cleared acquisition or operator-provided captures, validated layout/identity/history and dated snapshots, then shared normalized read service for portal and existing MCP. Keep dedicated UFC connector, model validation and forecasts gated on those results. No live ingestion, storage, production exposure or betting model in this change.

Metric definition design reference: https://benyamindsmith.github.io/fightr/reference/ufcstats_data.html (secondary source, not a current UFCStats HTML fixture).


## Candidate owner-only snapshot integration (#139)

The existing Sports Radar Worker can read operator-imported normalized snapshots from the existing D1 DB binding. No new Worker, service credential, OAuth scope, acquisition automation, public API or dashboard route. The new read-only MCP tool is advertised within the existing authenticated owner boundary and fails closed unless UFCSTATS_SNAPSHOT_ACCESS=enabled and DB is present. Keep the flag absent until source permission and real-capture validation are complete.

After review/approval, with an authorized actual saved fighter or fight page (never a synthetic fixture in production):

```sh
# From repository root: apply the isolated, idempotent table migration
cd apps/web
npx wrangler d1 execute DB --remote --file migrations/0003_ufcstats_snapshots.sql
cd ../..
# Operator-reviewed SQL from local capture; actual timestamp, not backdated
python scripts/ufcstats_html_import.py fighter.html --source https://ufcstats.com/fighter-details/07225ba28ae309b6 --captured-at ACTUAL_UTC_ISO_TIMESTAMP --d1-sql > snapshot.sql
# Inspect locally, do not commit or publish captures/SQL
cd apps/web
npx wrangler d1 execute DB --remote --file ../../snapshot.sql
```

The exporter uses a canonical HTTPS source and immutable primary key kind/provider ID/canonical UTC capture timestamp (milliseconds). It rejects oversized SQL/payloads, escapes SQL text, preserves the HTML hash and original imported time, and excludes raw HTML/history/statistical tables. A duplicate capture key fails rather than replacing prior evidence. Raw capture timestamp and origin are operator supplied, not independently authenticated. The hash identifies source bytes; not a cryptographic proof of source rights or authenticity. Do not import fixtures or personal data into production.

Only after actual source and layout validation, configure UFCSTATS_SNAPSHOT_ACCESS=enabled on open-sports-intelligence (not DevOps); keep_vars preserves it. Refresh the existing Sports Radar tool discovery after deployment. Example tool: get_ufcstats_snapshot, arguments:
```json
{"kind":"fighter","providerId":"07225ba28ae309b6","cutoff":"2026-12-12T23:00:00.000Z"}
```
Use the real UFCStats ID and a nonfuture exclusive capture cutoff; the example is illustrative, not evidence of available data. Exactly one newest strictly earlier capture is read by bound SQL parameters; source ID, timestamp, hash, normalization version, metric units, fighter identities and row structure are validated. Results include ageSeconds and live=false; no fallback to ESPN, no automatic fetch or prediction. Missing/disabled storage and invalid snapshots return explicit errors. Capture data is not full fight history or guaranteed point-in-time truth. Raw history tables remain local until a validated history schema is implemented.

Regression coverage includes SQLite execution of exported INSERT and migration, duplicate rejection, input bounds, owner MCP authorization and snapshot cutoff/identity checks. No remote D1 changes or actual data import performed by this PR. Real fixture acceptance, ingestion permission, identity mapping, historical features, UI/API parity and model validation remain separate gates.


## Bound schema initialization (supersedes credential-dependent bootstrap)

#195's validation passed but its production job had no repository-scoped Cloudflare account/token. Do not create, copy or expose additional credentials to repair this. The existing owner-authenticated Sports Radar MCP initialize handshake now performs only the fixed migration 0003 through the existing DB binding when the table is absent. If the table exists, verify its canonical schema without modifying it; mismatches and unavailable storage are reported rather than repaired or replaced. No caller-supplied SQL, new write tool, additional OAuth scope, public route, or UFCStats data-access enablement. The legacy bootstrap workflow now validates the migration only. Other sports continue operating if D1 is unavailable.

After the owner-approved deployment, refresh Sports Radar discovery to initiate the authenticated handshake and call get_health. Its ufcstats.schema must be ready (other states: missing, mismatch, unavailable); accessEnabled remains false until real data and rights gates are satisfied. get_health checks schema read-only and does not create tables. CI tests the actual SQL against SQLite, confirms migration text parity and idempotence, tests anonymous denial and existing-data preservation. Production D1 acceptance still requires the live owner handshake and status check; no captured records are inserted by this migration.

UFCStats direct fighter and completed-event pages were rechecked on 2026-12-12 after #195 and still return JavaScript browser verification, not usable statistics. Do not circumvent or silently substitute ESPN. Data acquisition and actual production import remain separate blockers.

## Direct acquisition candidate (supersedes offline-only acquisition)

`python -m scripts.ufcstats_harvest` now connects the direct HTTPS fetch path to the existing parser, validated SQLite/D1 SQL export and optional Wrangler publishing. It accepts canonical UFCStats event, fight or fighter IDs, follows only event-to-fight-to-fighter references, deduplicates, caps requests at 80, spaces requests by two seconds, refuses redirects, and stops on any source/parse error without publishing partial acquisitions. It uses no ESPN data, proxy rotation, browser challenge solver, new MCP server or new token. No schedule or production enablement is added while upstream access is blocked.

After obtaining actual permission covering automated acquisition and storage, and confirming the upstream provides the requested HTML without challenge bypass:

```sh
python -m scripts.ufcstats_harvest --event-id ACTUAL_16_HEX_ID --permission-reference APPROVAL_REFERENCE --output snapshots.sql
# Add --publish only with an existing authorized Wrangler session and after real layout validation.
```

The permission reference is an operator attestation, not proof or a grant of rights. The SQL includes only the existing fixed schema and normalized snapshots. Optional publishing uses the existing DB binding name and Wrangler authorization; no automatic retry or overwrite. D1 acceptance, owner MCP initialization, and `get_ufcstats_snapshot` on actual imported IDs remain required before enabling snapshot access. The current snapshot schema does not expose full fighter history or reliable round classification. Direct acquisition remains unverified: on 2026-12-12 the public completed events page returned browser verification and UFC published terms restrict automated collection. Synthetic CI tests do not demonstrate live upstream access. Do not merge as a completed live service until permission, real HTML, D1 publishing and MCP readback are verified.

## Headless Chromium acquisition (supersedes HTTP-only transport)

Install the pinned browser runtime locally: `python -m pip install playwright==1.51.0` and `python -m playwright install chromium`. The same harvester CLI now launches a standard headless Chromium context, navigates directly to canonical UFCStats detail URLs with JavaScript enabled, waits for expected page elements, and passes the rendered DOM to the existing parser. No alternative provider, CAPTCHA solver, stealth plugin, proxy rotation or access-control bypass. Explicit HTTP denial or missing statistics stops acquisition. Existing permission, bounded discovery and storage gates remain. CI includes an actual browser test with an intercepted synthetic JavaScript-rendered page. The existing workflow also accepts an optional real fighter ID and actual source authorization reference for a manual live smoke test; it produces local SQL only, without remote database writes. Live browser access, real layout validation, D1 insertion and production MCP readback are not yet established. Do not equate a successful fixture test with successful source acquisition.

## Current owner-only import workflow (supersedes older authorization-reference examples)

The custom permission_reference input and CLI argument have been removed. This was a local placeholder check, not provider authentication. Run the existing workflow on main with fighter_id, optional second_fighter_id, and publish=true for private D1 insertion and exact readback. GitHub owner and existing Cloudflare credential checks remain. No public redistribution, alternate provider or access-control bypass is introduced. Ordinary Chromium stops on denial or failed rendering, with bounded requests and pacing. Operators remain responsible for applicable source terms. Local invocation: `python -m scripts.ufcstats_harvest --fighter-id ACTUAL_16_HEX_ID --output snapshots.sql`. Production access still requires a successful import and enabled owner-only MCP snapshot access. Live CI has validated fighter profiles and a completed fight through temporary SQLite; production D1 and MCP readback are separate acceptance gates.
