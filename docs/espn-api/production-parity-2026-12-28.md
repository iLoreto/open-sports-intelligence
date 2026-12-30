# #117 — Production API/MCP analysis acceptance, 2026-12-28

**Verdict: NOT ACCEPTED.** This is a read-only production evidence update, not a fix or closure. All 16 event Deep Dive samples matched, but 14 of 40 planned pairs were unavailable due to Worker CPU exhaustion. Keep #117 open.

## Baseline and scope

- GitHub main: `23d1d3c92bdca08f0041bb29d8229ed6ccfdb348`; rechecked 2026-12-28T19:44:35.895Z.
- Production deployment `d04f1381-6a08-46d0-ab5d-cc4d62b5b7c8`, Worker version `f63b9b4c-65ae-4e57-a6a4-d480ecc7ec60`, 100% traffic. Cloudflare Workers Builds lookup by that version returned successful build `79402061-b01b-4d58-b14a-a358e2537131`, main commit `23d1d3c92bdca08f0041bb29d8229ed6ccfdb348`. This establishes build provenance, not merely approximate deployment timing.
- Main [Build web #495](https://github.com/iLoreto/open-sports-intelligence/actions/runs/52018651172) and [Production NBA smoke #335](https://github.com/iLoreto/open-sports-intelligence/actions/runs/52018651187) succeeded.
- Production matrix: 2026-12-28T19:37:00.988Z to 2026-12-28T19:42:58.465Z UTC (11:37–11:42 PST). Use separately scoped DevOps OAuth validation against actual REST and MCP; not mocked. Sequential requests paced about 5.5 seconds per Deep Dive pair (3.5 for standard). No load test or retry loop; no market inputs, credentials, config changes or simulated passes.
- One provider-confirmed ESPN event and one team-only pair per each of 16 advertised analysis leagues; sample sizes 5/10/20 represented across team comparisons (not each sample size in every league). Standard matchup on all eight advertised leagues. Includes scheduled, in-progress and completed event IDs (one final after penalties). Event status is at discovery, not a guarantee of status during the comparison.
- See [machine-readable diagnostic evidence](production-parity-2026-12-28.json) for exact ESPN discovery URLs, identities, request IDs, retrieval timestamps, snapshot IDs, fingerprints, model metadata, actual returned comparison fields and CPU-log timestamps.
- MATCH means both HTTP responses 200, equivalent normalized report/statistics, IDs and snapshot identity, and for Deep Dive also identical fingerprint/model. The standard matchup contract does not report model/fingerprint; null is not a verified value. DATA_CHANGED is inconclusive. UNAVAILABLE never means parity proven. A missing REST call is recorded as not run because the validator stops on an unsuccessful first MCP call.

## Matrix

| Contract | MATCH | UNAVAILABLE | Total |
|---|---:|---:|---:|
| Event Deep Dive | 16 | 0 | 16 |
| Team Deep Dive | 8 | 8 | 16 |
| Standard matchup | 2 | 6 | 8 |
| Total | 26 | 14 | 40 |

HTTP columns below use REST/MCP ordering. CPU-limit failures correlated by time and route; one request per case, no assertion that they fail on every invocation.

| League | Event ID | Event Deep Dive | Team IDs and sample | Team Deep Dive | Standard matchup |
|---|---|---|---|---|---|
| nba | 401910207 | MATCH (200/200) | 28/3, n=10 | MATCH (200/200) | UNAVAILABLE (not run/503) |
| nfl | 401873146 | MATCH (200/200) | 1/27, n=10 | MATCH (200/200) | MATCH (200/200) |
| nhl | 401893012 | MATCH (200/200) | 30/37, n=10 | UNAVAILABLE (503/200) | UNAVAILABLE (not run/503) |
| mlb | 401897386 | MATCH (200/200) | 19/10, n=5 | MATCH (200/200) | UNAVAILABLE (not run/503) |
| wnba | 401857080 | MATCH (200/200) | 3/6, n=10 | UNAVAILABLE (not run/503) | UNAVAILABLE (not run/503) |
| ncaaf | 401874423 | MATCH (200/200) | 259/349, n=5 | UNAVAILABLE (not run/503) | UNAVAILABLE (not run/503) |
| ncaam | 401909692 | MATCH (200/200) | 150/153, n=5 | MATCH (200/200) | UNAVAILABLE (not run/503) |
| ncaav | 401933362 | MATCH (200/200) | 221/97, n=10 | UNAVAILABLE (not run/503) | MATCH (200/200) |
| epl | 401878736 | MATCH (200/200) | 388/363, n=20 | UNAVAILABLE (not run/503) | — |
| champions | 401915367 | MATCH (200/200) | 359/86, n=5 | UNAVAILABLE (not run/503) | — |
| seriea | 401874836 | MATCH (200/200) | 109/107, n=10 | MATCH (200/200) | — |
| laliga | 401882764 | MATCH (200/200) | 85/1068, n=20 | MATCH (200/200) | — |
| bundesliga | 401884700 | MATCH (200/200) | 132/137, n=5 | MATCH (200/200) | — |
| ligue1 | 401876370 | MATCH (200/200) | 160/6851, n=10 | UNAVAILABLE (not run/503) | — |
| ligamx | 401938872 | MATCH (200/200) | 219/218, n=20 | UNAVAILABLE (not run/503) | — |
| mls | 401938809 | MATCH (200/200) | 9727/189, n=5 | MATCH (200/200) | — |

The two previously reproduced CPU failures from [#234](https://github.com/iLoreto/open-sports-intelligence/pull/234) (MLB Dodgers/Yankees 19/10 and NCAAM Duke/North Carolina 150/153, sample 5) **now match**. These are exact reproductions of those team-only inputs. Other cases still exceed the runtime CPU limit. Not a blanket CPU fix.

## Runtime diagnosis

All 40 comparisons obtained DevOps OAuth HTTP 200. Fourteen unsuccessful cases match Cloudflare Workers Observability error `Worker exceeded CPU time limit.` within two seconds of validator start on active version `f63b9b4c-65ae-4e57-a6a4-d480ecc7ec60`: one GET /api/teams/deep-dive and thirteen POST /mcp. The window was 19:36:55–19:43:10 UTC. Logs also included two same-time CPU exception entries at 19:38:21.858 for another request; not attributed to the matrix. The observed failures had no application request ID, not the app's typed admission-limit response. No evidence of snapshot mismatch or rejected authentication. Do not assert a numeric CPU limit or paid/free plan: script settings returned standard usage model and no explicit limit; subscription lookup denied for missing billing scope.

All successful Deep Dives reported partial coverage; output parity does not establish complete data or probability calibration. The two successful standard matchup responses contained null model/fingerprint/coverage metadata by contract. None of the successful comparisons reported different normalized statistics.

### Installed ChatGPT spot checks

- NBA standard matchup 401910207 at 19:43:55.187 UTC: MCP -32603 Internal error; runtime CPU exception at 19:43:56.202.
- WNBA team Deep Dive 3/6, n=10 at 19:44:01.294 UTC: MCP -32603 Internal error; runtime CPU exception at 19:44:02.265 (duplicate telemetry rows at same timestamp).
- Liga MX event Deep Dive 401938872 at 19:44:07.396 UTC: successful installed human connector response; snapshot and fingerprint exactly equal the earlier production API/MCP pair. Partial coverage preserved.

Post-matrix smoke at 2026-12-28T19:44:35.906Z: PASS, health 200, OAuth 200, actual authenticated NBA scoreboard 200 with 4 events; backgroundScanning false. This is a workload-specific runtime reliability issue, not a total service outage. Full installed connector acceptance, browser/physical-device coverage and alternate inputs remain incomplete.

### Separate infrastructure finding (do not modify here)

Cloudflare GET schedules reports a legacy `*/2 * * * *` cron on the live analysis Worker created November 2, 2026, and an observed scheduled invocation at 19:40:36.707 UTC logged `Handler does not export a scheduled() function`. This is separate from the manual-only market scanning policy and is not established as cause of request CPU failures. Owner should review in separate infrastructure work; no cron deletion or schedule change in this audit.

## Next acceptance gates

1. Profile *actual* runtime CPU across failed routes and verify account CPU entitlement/settings. Do not weaken snapshot/model/statistical equivalence, provider bounds, auth, rate limits, or shared-service architecture to hide failures. Establish whether focused shared-path optimization or an explicitly owner-approved capacity plan is needed.
2. Reproduce the 14 failed requests after the approved fix, then rerun the representative matrix with identical inputs where still available. Account for changing snapshots honestly; a single successful retry is not proof of reliability.
3. Extend installed ChatGPT acceptance and browser coverage, including error behavior; confirm supported historical/live/future/empty/invalid cases without flooding production. Fixture matrix from #231 already covers additional sample sizes and partial histories; it is not a production pass.
4. Keep #117 open. This evidence-only PR changes no runtime code or configuration. R2, PR CI and owner approval required before any merge; no production rollout authorized here.


## Owner-authorized follow-up — cron cleanup and CPU investigation (2026-12-28, 11:54–11:57 PST)

The original 40-pair matrix and its JSON evidence above are unchanged. The following is a separate follow-up, not a replacement acceptance run.

- Owner explicitly authorized removing the obsolete analysis Worker cron. Read the current Cloudflare schedules, confirmed the sole schedule was `*/2 * * * *`, then replaced that Worker's schedules with an empty list. Read-back GET confirmed no schedules. The independent `moneypuck-harvester` schedule remains `0 12 * * *` (04:00 PST, 05:00 PDT). The analysis Worker's checked-in Wrangler configuration already has no triggers; no repository config change is necessary. No deployment, billing, auth or source-code change. This removes 720 scheduled trigger opportunities per day; no claim that it fixes the CPU exceptions.
- Refresh verified the active production deployment and version unchanged, main still `23d1d3c92bdca08f0041bb29d8229ed6ccfdb348`. Authenticated NBA smoke PASS at 19:54:19 UTC after cleanup.
- Two bounded exact-input retests, on the same version and without a runtime patch:

| Previously unavailable case | Retest (UTC) | Result |
|---|---|---|
| NBA standard, event 401910207 | 19:54:59 | MATCH, REST/MCP 200/200, snapshot and normalized report equal |
| WNBA team DD, teams 3/6, n=10 | 19:57:05.964 | MATCH, REST/MCP 200/200, snapshot, model, fingerprint, team statistics, H2H and normalized report equal |

WNBA retest snapshot: `espn-normalized-v1:a6252962e853cc92eb70b6ed663aa88b03440cf42fcb6535f601c5eddffbd384`; report fingerprint `5dac9ffc09bc97591b4e8b97175b0fca3c6b825fa45624aa1663641ae2655aed`; model `historical-lean-v1`; coverage partial, historyPartial false. The two original failures remain valid observations; these retests demonstrate intermittence, not a causal relationship to cron removal or reliable global acceptance.

### CPU investigation
- Cloudflare version lookup confirms standard usage model but omits runtime limits; account entitlement lookup was denied (missing billing scope). The [Workers limits documentation](https://developers.cloudflare.com/workers/platform/limits/#cpu-time) distinguishes active CPU from network wait, and states the default CPU budget is established at version upload. Neither actual budget nor billing tier is established here.
- Two CPU profile requests for the active version returned HTTP 404 / Cloudflare 10393: "No recent executions were found for this Worker." Telemetry key discovery within the original failure window yielded wall-duration and application diagnostic fields but no CPU-time field; invocation logs and traces are disabled in the current configuration. Therefore no CPU profile or measured code hotspot was obtained.
- Reviewed the shared provider transport (`espn-service.ts`), shared analysis (`matchup-analysis.ts`), normalized snapshot and Deep Dive report generation. Team-only comparisons resolve two profiles and fetch at least three season schedules per team (five for NFL/NCAAF), plus standings and injury metadata; event comparisons use the event summary and generally two seasons (five for NFL/NCAAF). Large upstream JSON buffering and parsing, schedule normalization, and canonical hashing are candidates for measurement, not confirmed causes. Prior #234 already bounds and compacts provider data; reducing history, changing snapshots or loosening bounds without evidence would jeopardize parity.
- Next: obtain the actual CPU entitlement/version budget and per-invocation CPU evidence or a valid profile; if needed, owner-authorize time-bounded observability configuration / preview instrumentation with only safe route, byte and stage measurements. Establish a measured hotspot and regression baseline before any runtime patch. Rerun all originally unavailable cases and full matrix after an approved fix; extend installed connector acceptance.

**DTRD remains blocked at acceptance:** prior PR CI passed; follow-up evidence commit requires its own CI and independent R2/owner review. No merge, code deployment or speculative optimization. Keep #117 open.
