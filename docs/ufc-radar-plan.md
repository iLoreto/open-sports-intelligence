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


## Phase 2c — automatic fighter history date discovery (candidate)
PR #187 is merged, its five post-merge workflows passed, and the existing installed history tool passed a fresh March 7 sample at 2026-12-12 20:34 UTC. The new fighter-profile tool was not yet exposed in the current ChatGPT session; production profile acceptance is separate. #188 offline UFCStats importer is merged, but live HTML acquisition remains unverified.

PR #189 initial diagnostic run 49023188189 (2026-12-12 20:35 UTC) verified the actual ESPN common athlete JSON for Charles Oliveira (2504169, 49 event entries) and Diego Lopes (4881999, 36 entries). The events array contains compound sport/league/card/bout UID strings; eventsMap is keyed by those UIDs and contains card ID, uid, gameDate, gameResult, opponent and status. These counts are provider index entries, not validated complete career totals.

Candidate extension to existing get_ufc_fighter_history: omit dates to discover up to ten recent distinct Pacific-date scoreboard probes from this index. Example:
```json
{"league":"ufc","athleteId":"2504169","cutoff":"20261212"}
```
Verify athlete identity, UFC league UID, matching card ID, bout UID, date and opponent ID. Derive candidate dates from provider gameDate in America/Los_Angeles; international or timezone mismatches may remain unverified. Use the existing dated scoreboard service to match the exact card/bout/opponent IDs and exclude unfinished or post-cutoff bouts. Do not trust index gameResult alone. Return the original recent-five/ten observed samples, date-source outcomes, index provenance, selected dates and unverified candidates. Never treat a failed request or incomplete sample as a career total. Explicit dates retain the existing mode and output. At most one bounded index request and ten bounded scoreboard requests; no new provider, automatic retry, background scan or authentication changes. Historical data is not a point-in-time archive.

Fixture tests cover identity mismatch, malformed/missing index, UTC cutoff, Pacific dates, duplicate keys, cross-check mismatches, upstream 403, manual compatibility and ten-date cap. Live PR/manual ESPN checks require a known completed bout for each fighter, report all missing/unverified candidates and do not add scheduled discovery. CI and installed-tool acceptance required; refresh schema after approved deployment. Full career results, finish methods, granular statistics, official weigh-ins and probability model remain separate.
