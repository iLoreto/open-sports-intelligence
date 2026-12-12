# UFC Radar future update

Original planning scope below; implementation status is tracked in #139 and the dated acceptance notes.

## Modules
- Read-only UFC event/fighter/fight API with stable identifiers, verified sources, timestamps, cancellation status and tests.
- Independent fight probabilities and method-of-victory analysis with citations and versioning.
- Kalshi/Novig provider adapters with per-provider quote availability, market matching by settlement rules, fees, bid/ask, liquidity and freshness.
- Manual refresh only; no order placement. Check API access and public redistribution permissions before enabling quotes.
- Google Sheets export: one tab per numbered UFC event (e.g. UFC 334), with cited fight research, independent forecasts, market snapshots and outcome review. Fight Nights use date-based tabs.
- Cloudflare preview deployment on PRs; mobile and regression tests for NBA and tennis.

## Acceptance
No fabricated prices, no silent substitution of providers, no secret credentials in the browser, and no overwriting community research notes.


## Phase 1 — production acceptance (2026-12-12)
PR #183 merged and the refreshed ChatGPT schema was exercised at 19:13 UTC: UFC 335 card 600061401 and all 13 individual bouts passed; historical 600062700 and bout 401938020 passed; an unknown ID returned the expected explicit error. Live round statistics were not validated. All five PR CI workflows passed.

## Phase 2a — candidate bounded fighter history
New owner-authenticated read-only general MCP tool get_ufc_fighter_history:
```json
{"league":"ufc","athleteId":"2504169","dates":["20260307","20261205","20261212"],"cutoff":"20261212"}
```
Use athlete IDs from scoreboard competitors, not bout IDs. Select up to ten distinct league-local scoreboard dates, including only dates at or before the UTC-exclusive cutoff date (midnight UTC). The cutoff must not be future. The sample excludes non-completed bouts and bout timestamps at/after cutoff, deduplicates exact bout IDs, excludes conflicting duplicates, reports per-date provenance and failed/empty dates, and returns up to five and ten observed completed bouts, wins/losses/unknown counts and time since latest observed bout. It does not guarantee the actual last five/ten career fights; caller-selected dates can miss events. Unknown outcomes are not inferred draws. Current provider results are not point-in-time archived snapshots. Career records in historical scoreboard responses may be today's records and are deliberately omitted. Scheduled rounds are not finish rounds.

Pre-implementation live evidence from the existing installed MCP: 20260307 returned athlete 2504169 Charles Oliveira vs Max Holloway (bout 401838265), marked final and Oliveira winner; 20261205 returned no Oliveira bout; 20261212 returned scheduled Oliveira vs Diego Lopes (401913649). Historical Oliveira record displayed 37-11-0, the same as the current card, demonstrating why historical records must not be treated as pre-fight features. New tool requires CI, R2, owner approval, deployment and installed schema refresh; test the example after deployment and confirm exactly one observed completed bout. No active portal history endpoint or dedicated UFC connector in this PR.

## Phase 2b — pending source validation
ESPN athlete detail, stats and gamelog endpoint variants could not be verified directly in the current research runtime; do not enable speculative URLs. Evaluate official UFCStats historical fight/round data and physical profiles, official UFC weigh-ins, and ESPN athlete resources using known IDs and permitted access under #123. Establish approved source contract, stable cross-provider identity mapping, explicit metric definitions and as-of snapshot semantics before enabling ingestion. No automated scraping, new provider, entitlement change, or validated probabilities introduced here.


### Phase 2b — provider discovery gate (2026-12-12)
PR #185 merged and four reported CI workflows passed; installed ChatGPT tool discovery still does not advertise get_ufc_fighter_history at this check. Production acceptance remains pending; no independent GitHub review record was found.

Existing ESPN athlete route candidates (Charles Oliveira athlete ID 2504169) are tested by scripts/ufc-espn-discovery.mjs in GitHub Actions on relevant PRs or manual ESPN checks, not scheduled discovery. Run locally with Node 24:
- node --test scripts/ufc-espn-discovery.test.mjs
- node scripts/ufc-espn-discovery.mjs

The diagnostic uses fixed endpoints, bounded sequential requests, 12s timeout, 512 KiB cap, no redirects, no credentials or $ref traversal. Logs HTTP status, JSON shape, identity and timestamp only. A candidate-json result is not evidence of meaningful stats/history or licensing; review the exact schema, verify a second athlete, compare official results and add fixtures before implementing any production adapter. Existing ESPN smoke checks remain required and unchanged. Direct access from the current assistant runtime failed DNS and the three common athlete URLs were inaccessible via web research; neither is an upstream HTTP 404.

Source evaluation:
- UFC official athlete page: https://www.ufc.com/athlete/charles-oliveira — manually viewable stats and records; https://www.ufc.com/terms restricts automated collection on the site. Do not scrape or assume UFCStats redistribution rights; resolve #123 first.
- UFCStats: https://ufcstats.com/ — desired fight/round-level source, programmatic access and redistribution permission not established.
- UFCalendar: https://api.ufcalendar.com/docs — documented fighter/history and career stats; candidate third-party provider only, verify licensing, key/quota and costs before use.
- PropTechUSA: https://ufc.proptechusa.ai/docs — documented fighter/bout stats and cross-provider identifiers; candidate only, verify license, plan and coverage. No purchase or credentials authorized.
- Cito: https://www.citoapi.com/ufc-stats-api/ — documented round/strike/takedown data; candidate only, verify access, rights and pricing.

Phase 2b acceptance requires confirmed full names and identities, physical units, dated completed opponent history, finish method/round, round strike and grappling counts and denominators, coverage and observedAt/fetchedAt. No market input, historical leakage, inferred missing data or new production provider in the discovery PR.
