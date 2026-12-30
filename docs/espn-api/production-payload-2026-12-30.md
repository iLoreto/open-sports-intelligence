# #117 — live payload evidence and scoped NCAAM standings fix (December 30, 2026)

## Verified main and production

- PR #238 merged into main `e4f49b069133e36e4f6e20deb2a26f0d6de3fe8f`. All six main workflows passed. Cloudflare build `36a631ca-c31b-4ccb-9b0c-cecad5fb1bba` mapped to version `e601f702-8d57-400c-b578-f3ce3b15fe1c`, deployment `1a49e3bd-a385-4782-96d7-c00bf34edd97`, 100% traffic. Authenticated NBA smoke passed health/token/scoreboard 200/200/200; six events, backgroundScanning false. Cron absent.
- Owner-authorized temporary single named diagnostic binding (`ANALYSIS_PAYLOAD_DIAGNOSTICS=enabled`, provided as a secret_text binding for safe single-binding change, not a credential). Enabled invocation logging for the window; no traces, billing, auth, provider access, limits or source changes. Window 2026-12-30T22:46:21.795Z–2026-12-30T22:46:54.163Z (14:46 PST); temporary version `f646de51-5f8f-4d47-80f2-10b5e18b6160` then flag removed. Restored active version `e9bd199b-a779-493c-93cb-02e0db176254`, deployment `dafa4bd5-5489-40a9-bd9c-385014619dc2`. Both binding operations created configuration-only versions, with identical script ETag `f3b55efe7ddbef635e492397beb190133554af1de6f6f09d8254651851a781be`, existing binding metadata and runtime settings. Verified exact original observability, original secret names/types, flag absent, 100% restored traffic, cron absent. No forced rollback. Post-cleanup NBA authenticated smoke PASS (2026-12-30T22:51:58.615Z, 200/200/200, six events).
- The current effective CPU quota is still unknown from previous billing-scope denial. No billing changes. No production profile frames from prior attempts.

## Measured production results (instrumented only)

Recovered all **170 stage rows** and all eight corresponding analysis invocation logs, by application request ID and Cloudflare platform request ID. Every analysis pair had HTTP 200/200, matching snapshot/statistics and fingerprints where applicable. All eight invocation outcomes ok. No ESPN 403 in these four targeted pairs. Read bytes below are complete **successfully parsed** upstream decoded-stream bytes summed per invocation; do not count each of three phase rows separately. NCAAM's rejected standings body is not included; exact full size unknown.

| Contract / event | Complete parsed bytes per transport | API CPU / wall ms | MCP CPU / wall ms | Oversize |
|---|---:|---:|---:|---|
| Serie A DD 401874836 | 1,498,495 | 36 / 542 | 47 / 452 | none |
| Champions DD 401915367 | 1,003,081 | 38 / 330 | 36 / 433 | none |
| La Liga DD 401882764 | 1,560,410 | 42 / 331 | 42 / 305 | none |
| NCAAM standard 401909692 | 2,410,108 | 87 / 303 | 93 / 526 | standings > 4,194,304 B (both) |

Six soccer analysis invocations each fetched seven routes: summary, standings, injuries and four schedules. All completed parse. Both NCAAM analyses fetched eight routes, with seven complete and standings HTTP 200 but rejected by the 4 MiB decoded body limit. The current shared normalizer converts failed standings to null, so parity is genuine but coverage not complete; `historyPartial` refers to schedules, not standings. The NCAAM reads consumed strictly more than 6,604,412 bytes including the rejected standings transfer; 2,410,108 parsed. Neither actual total rejected body size nor per-stage CPU time is known. Logging added overhead, so these timings are not controlled performance benchmarks or proof of the historical CPU exhaustion root cause.

## Direct provider verification and narrow fix

Observed the actual public ESPN event [summary](https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/summary?event=401909692), with header team groups for Texas Tech (2641, conference 8, parent 50) and Duke (150, conference 2, parent 50), `isConference:true`. Verified [Texas Tech team profile](https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/teams/2641) has the same group object for historical team comparison. Tested documented group query from [SportsDataverse endpoint reference](https://sportsdataverse-py.sportsdataverse.org/docs/0.2.0/mbb/reference/site) against the provider directly:

| Scoped endpoint | Response text UTF-8 bytes | Returned group / membership | Record |
|---|---:|---|---|
| [group 2](https://site.api.espn.com/apis/v2/sports/basketball/mens-college-basketball/standings?group=2) | 319,393 | Atlantic Coast Conference, 18 entries, Duke 150 | 11-2 |
| [group 8](https://site.api.espn.com/apis/v2/sports/basketball/mens-college-basketball/standings?group=8) | 285,554 | Big 12 Conference, 16 entries, Texas Tech 2641 | 10-3 |

Measured two scoped responses total **604,947 bytes**, more than **85.5% smaller** than the minimum rejected unscoped body (the exact unscoped total is unknown). These are direct response-text measurements from a separate provider client, not production Worker measurements; bytes, teams and records may change. Confirmed response root ID and conference flag, matching provider team ID and overall record. This is stronger than increasing the existing cap or blindly truncating a complete league table.

- Only NCAAM: use validated numeric conference IDs from ESPN event summary or team profile, never caller inputs, hardcoded team mappings or names. Deduplicate same-conference queries; at most two distinct conference requests. Require response's root conference ID and flag match the requested ID and project only the actual selected team row via existing standings normalizer. Do not expose internal group identifiers or change report schema, model or schedule coverage.
- Missing/untrusted affiliation for either team preserves the original league request (still bounded; may fail). A scoped failure leaves that team's standing null as before; never retry the oversized league response or substitute a mismatched group. No cap changes, new provider, retry, cache or scheduled job. Scoped records intentionally become available and thus can change normalized snapshot IDs relative to the old missing standings result.

## Validation / DTRD

Local Node 24.24.0: `node --experimental-strip-types --test worker/index.test.ts worker/espn-service.test.ts scripts/profile-analysis.test.mjs` from apps/web **100 pass / 0 fail / 0 skip**. Tests cover actual API and authorized MCP adapter standard / event and team Deep Dive parity, exact conference queries, dedup, missing/invalid affiliation fallback, no broad retry on scoped 403, wrong group, missing row. Existing 97 regression tests unchanged and passing. Added one bounded shared NCAAM live check to existing ESPN CI smoke for unscheduled runs only. No local full build, TS typecheck, Playwright or live CI network execution; required CI. [Evidence JSON](production-payload-2026-12-30.json) contains safe route classes, byte counts, request/snapshot IDs and settings readback, no raw payloads or credentials.

After review and owner merge, check actual production scoped request bytes/CPU/standings and parity with temporary probe, disable immediately, then resume the remaining matrix with bounded batches. **Do not close #117:** only four targeted input pairs verified on #238, not the full cross-league matrix; previous intermittent platform CPU failures not reproduced/resolved definitively, and previous provider 403 has not been established as persistent. No change to Cloudflare CPU plan or automatic deployment authority.
