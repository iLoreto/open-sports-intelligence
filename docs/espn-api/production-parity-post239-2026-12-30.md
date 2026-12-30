# #117 — post-#239 production acceptance, December 30, 2026

**Verdict: NCAA standings fix accepted for the tested inputs; full representative matrix completed, overall #117 acceptance BLOCKED.** 33 MATCH / 7 UNAVAILABLE / 0 DATA_CHANGED / 0 NOT RUN. All 17 previously outstanding or failed December 30 inputs matched, but seven other cases still terminate at the Cloudflare CPU limit. No runtime patch in this evidence-only PR. Keep #117 open.

## Provenance and configuration

- Main `10b98fab575a04d90e667870ea33d921e0fdfc62` (owner merge #239), [Build web](https://github.com/iLoreto/open-sports-intelligence/actions/runs/52857468903) and [production NBA smoke](https://github.com/iLoreto/open-sports-intelligence/actions/runs/52857468929) successful. Cloudflare build `71391d87-106e-46de-84da-262cb80a1b07` maps version `97102530-36b1-42e2-b8a6-23837152cdad` to that commit at 100% traffic.
- Authorized temporary invocation logging and the one named non-credential diagnostic flag, 22:58:45.860–22:59:13.051 UTC (14:58–14:59 PST). Three controlled input pairs on temporary version `9b9f4d79-b656-4b48-b068-b4eb5afe3d05`; flag deleted and exact observability, preexisting binding names/types and secret names/types restored. The config-only version `889aba80-6249-4701-bcfb-2185d63c738c` had a differing script ETag after settings operations; to avoid treating config lineage as code identity, explicitly reselected the exact original #239 build `97102530-36b1-42e2-b8a6-23837152cdad` at 100%, without force, deployment `2c11a349-0be6-45d1-bd7a-880c3463440a` 22:59:51.861 UTC. This is the current merged main version, **not a rollback to old application code**. Confirmed original settings, no diagnostic flag, no cron and original version identity. No billing, authorization or existing secret changes. Post-restoration authenticated scoreboard smoke 200/200/200, six events, backgroundScanning false.
- Main SHA and active deployment reverified after the full run. Effective CPU quota remains unknown; prior billing scope denied and dashboard fallback reached sign-in. No subscription or limit change.

## Confirmed NCAA fix

All six instrumented analysis invocations succeeded. Recovered 174/174 diagnostic stage rows, six corresponding invocation logs, no failed body/parse stages. Event 401909692 Texas Tech 2641 / Duke 150 uses two standings responses; Duke 150 / North Carolina 153 team comparison uses exactly one. No league-wide standings response.

| Contract | Standing bytes per transport | Total parsed bytes per transport | REST CPU / wall ms | MCP CPU / wall ms | Parity |
|---|---:|---:|---:|---:|---|
| Standard event 401909692 | 604,947 (285,554 + 319,393) | 3,015,055 | 57 / 446 | 78 / 533 | MATCH |
| Event DD 401909692 | 604,947 | 3,015,055 | 59 / 652 | 59 / 450 | MATCH |
| Team DD 150/153 n=5 | 319,393 | 3,602,338 | 63 / 216 | 68 / 407 | MATCH |

Before #239 the same standard event parsed 2,410,108 bytes but read and dropped the standings body >4,194,304 bytes, consuming >6,604,412 bytes total. After, 3,015,055 successfully parsed bytes (over 54% below the previous minimum consumed); 604,947 standings bytes (>85.5% smaller than previous rejected minimum). CPU 87 → 57 ms REST (34.5% lower) / 93 → 78 ms MCP (16.1% lower). Single instrumented pairs, not a controlled benchmark, causal CPU hotspot or guaranteed improvement. Payloads and runtime vary. See previous [payload report](production-payload-2026-12-30.md).

Installed ChatGPT NCAAM standard check at 23:06:04.217 UTC after reselecting original #239 version: Texas Tech Big 12 10-3 and Duke ACC 11-2; identical snapshot to the standard REST/MCP matrix result `espn-normalized-v1:0e20c6b1be4833508990f492bdb6eebe27a08ae0ed9aa4bb9b7f339687bd2bc5`, historyPartial false. This confirms real returned standings, not only successful fetches.

## Full representative acceptance matrix

All 40 original Dec 28 inputs, same IDs and samples. 23:01:33.991–23:05:40 UTC (15:01–15:05 PST; last start 2026-12-30T23:05:39.048Z). Sequential, ~5–8 seconds between pairs (4.4 s spacing after each result, short break between batches), no repeated retries or load test, flag off on exact original main version. Stop threshold three consecutive unavailable responses never reached. All authentication calls HTTP 200. First 17 inputs match; all 40 attempted. Successful Deep Dives remain partial coverage by contract. Standard contract does not report model/fingerprint. No cross-version combining, no retry counted as success; MATCH verifies normalized statistics/snapshot and fingerprint/model where applicable only for one pair.

| Contract | MATCH | UNAVAILABLE | Total |
|---|---:|---:|---:|
| Event Deep Dive | 14 | 2 | 16 |
| Team Deep Dive | 12 | 4 | 16 |
| Standard matchup | 7 | 1 | 8 |
| Total | 33 | 7 | 40 |

| League | Contract | Input | HTTP REST/MCP | Outcome |
|---|---|---|---|---|
| champions | deep_dive_matchup | 401915367 | 200/200 | MATCH |
| seriea | deep_dive_matchup | 401874836 | 200/200 | MATCH |
| laliga | deep_dive_matchup | 401882764 | 200/200 | MATCH |
| bundesliga | deep_dive_matchup | 401884700 | 200/200 | MATCH |
| ligue1 | deep_dive_matchup | 401876370 | 200/200 | MATCH |
| ligamx | deep_dive_matchup | 401938872 | 200/200 | MATCH |
| mls | deep_dive_matchup | 401938809 | 200/200 | MATCH |
| nba | deep_dive_teams | 28/3, n=10 | 200/200 | MATCH |
| nfl | deep_dive_teams | 1/27, n=10 | 200/200 | MATCH |
| mlb | deep_dive_teams | 19/10, n=5 | 200/200 | MATCH |
| ncaam | deep_dive_teams | 150/153, n=5 | 200/200 | MATCH |
| seriea | deep_dive_teams | 109/107, n=10 | 200/200 | MATCH |
| laliga | deep_dive_teams | 85/1068, n=20 | 200/200 | MATCH |
| bundesliga | deep_dive_teams | 132/137, n=5 | 200/200 | MATCH |
| mls | deep_dive_teams | 9727/189, n=5 | 200/200 | MATCH |
| nfl | analyze_matchup | 401873146 | 200/200 | MATCH |
| ncaav | analyze_matchup | 401933362 | 200/200 | MATCH |
| nba | deep_dive_matchup | 401910207 | 200/200 | MATCH |
| nhl | deep_dive_matchup | 401893012 | 200/200 | MATCH |
| nfl | deep_dive_matchup | 401873146 | 200/200 | MATCH |
| mlb | deep_dive_matchup | 401897386 | 200/200 | MATCH |
| wnba | deep_dive_matchup | 401857080 | 503/200 | UNAVAILABLE |
| ncaaf | deep_dive_matchup | 401874423 | not run/503 | UNAVAILABLE |
| ncaam | deep_dive_matchup | 401909692 | 200/200 | MATCH |
| ncaav | deep_dive_matchup | 401933362 | 200/200 | MATCH |
| epl | deep_dive_matchup | 401878736 | 200/200 | MATCH |
| nhl | deep_dive_teams | 30/37, n=10 | not run/503 | UNAVAILABLE |
| wnba | deep_dive_teams | 3/6, n=10 | 200/200 | MATCH |
| ncaaf | deep_dive_teams | 259/349, n=5 | not run/503 | UNAVAILABLE |
| ncaav | deep_dive_teams | 221/97, n=10 | 200/200 | MATCH |
| epl | deep_dive_teams | 388/363, n=20 | 200/200 | MATCH |
| champions | deep_dive_teams | 359/86, n=5 | not run/503 | UNAVAILABLE |
| ligue1 | deep_dive_teams | 160/6851, n=10 | not run/503 | UNAVAILABLE |
| ligamx | deep_dive_teams | 219/218, n=20 | 200/200 | MATCH |
| nba | analyze_matchup | 401910207 | 200/200 | MATCH |
| nhl | analyze_matchup | 401893012 | 200/200 | MATCH |
| mlb | analyze_matchup | 401897386 | not run/503 | UNAVAILABLE |
| wnba | analyze_matchup | 401857080 | 200/200 | MATCH |
| ncaaf | analyze_matchup | 401874423 | 200/200 | MATCH |
| ncaam | analyze_matchup | 401909692 | 200/200 | MATCH |

## CPU failure evidence

Seven distinct exceptions with exact message `Worker exceeded CPU time limit.` on the active main version, each within one second of a corresponding unsuccessful validator start, consistent with failing route. Six POST /mcp, one GET /api/games/deep-dive. Failed transports lack application request IDs; no app log stage for those seven platform request IDs. That absence is not proof they failed before application code (logs may be incomplete). No recorded ESPN provider HTTP 403 in the matrix window, not proof of global upstream reliability.

| Case | Validator start UTC | Exception UTC | Route |
|---|---|---|---|
| wnba deep_dive_matchup | 2026-12-30T23:03:59.582Z | 2026-12-30T23:04:00.144Z | GET /api/games/deep-dive |
| ncaaf deep_dive_matchup | 2026-12-30T23:04:05.055Z | 2026-12-30T23:04:05.234Z | POST /mcp |
| nhl deep_dive_teams | 2026-12-30T23:04:27.238Z | 2026-12-30T23:04:27.509Z | POST /mcp |
| ncaaf deep_dive_teams | 2026-12-30T23:04:38.145Z | 2026-12-30T23:04:38.391Z | POST /mcp |
| champions deep_dive_teams | 2026-12-30T23:04:54.724Z | 2026-12-30T23:04:54.975Z | POST /mcp |
| ligue1 deep_dive_teams | 2026-12-30T23:04:59.853Z | 2026-12-30T23:05:00.102Z | POST /mcp |
| mlb analyze_matchup | 2026-12-30T23:05:22.553Z | 2026-12-30T23:05:22.659Z | POST /mcp |

Cloudflare GraphQL adaptive metrics 23:01:30–23:05:45 UTC, all Worker invocations, not exclusively the validator:

| Outcome | Requests | CPU p50 ms | CPU p99 ms |
|---|---:|---:|---:|
| exceededResources | 7 | 18.446 | 19.092 |
| success | 106 | 41.805 | 289.602 |

These are aggregate observed quantiles, not the configured limit. The distribution and prior intermittent failures support prioritizing effective account/version CPU entitlement investigation. Cloudflare [CPU limits documentation](https://developers.cloudflare.com/workers/platform/limits/#cpu-time) describes per-isolate flexibility and plan-specific limits applied at version upload. No evidence of actual entitlement; do not infer tier from these observed CPU values. No valid production application-frame CPU profile yet. Seven failures are unrelated to NCAAM standings on this run.

## DTRD / next gates

- Documentation only; [machine-readable evidence](production-parity-post239-2026-12-30.json) preserves validated request IDs, metrics, stage counts, conditions and exact 40 results. No raw provider responses or credentials.
- Reconcile actual account/version CPU limit through authorized read access; if deployment is on a constrained plan, evaluate a bounded approved CPU configuration/capacity solution, not blind plan changes. If quota does not explain failures, acquire representative production profile or isolate-level support evidence and test a narrowly justified performance fix. Do not loosen payload caps or change historical/model/snapshot semantics to hide failures.
- Once an approved fix is deployed, repeat failed cases and the entire matrix; expand installed ChatGPT and browser/physical device coverage (one targeted installed spot check here, not exhaustive). Keep #117 open. Review and owner merge required; no code merge by agent.
