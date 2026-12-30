# #117 — CPU and ESPN reliability follow-up, December 30, 2026

**Acceptance remains BLOCKED.** Owner authorized reopening #117; verified open after #236 was merged. This change is an offline diagnostic harness and follow-up evidence only, not a runtime patch, deployment, capacity change, or issue closure.

## Baseline

- Main: `2923384fe692660bf6b29be205c51ed9ea0e06e1` (merge #236). PR CI and main build/smoke CI completed successfully. Cloudflare build `45c5b22a-6f7b-49ca-bf98-85aefc74dad4` independently maps the active version `53ffb26a-1b13-42a3-ab71-96f4e508a47b` at 100% traffic, deployment `328fdee9-3657-4771-9d57-429b2f9a0462`, to this main SHA.
- The analysis Worker's obsolete cron remains absent; separate MoneyPuck daily cron remains `0 12 * * *`. No settings, billing, authentication or source changes during the current investigation.
- Production authenticated NBA scoreboard smoke passed at 20:19:23.992 UTC (12:19 PST). This is not analysis acceptance. The Dec 28 [40-pair matrix](production-parity-2026-12-28.md) remains immutable historical evidence (26 MATCH, 14 UNAVAILABLE).

## December 30 production tests

14 previously unavailable inputs re-run at 20:23:38–20:25:02 UTC with the same event/team IDs/sample values. All transports returned HTTP 200. Thirteen first-attempt MATCH, one DATA_CHANGED (MLB standard, event 401897386: different snapshot and team statistics; never count as a pass). A single bounded MLB confirmation at 20:25:36.946 UTC MATCH (same normalized report/snapshot, no model/fingerprint in standard contract). Thus **14/14 formerly unavailable unique inputs matched on at least one current-deployment pair**.

Actual installed ChatGPT Sport Radar checks at 20:26:28–20:26:39 UTC: NBA standard 401910207, WNBA team 3/6 sample 10, NCAAM standard 401909692 all succeeded and matched the corresponding validator's snapshot. WNBA also matched its fingerprint; standard contracts do not expose fingerprints. This is three targeted installed connector checks, not exhaustive browser or installed-connector acceptance.

The remaining representative matrix was started at 20:27:35 UTC, paced sequentially about 6–8 seconds per pair; nine event Deep Dives MATCH, then three consecutive HTTP 503s. Stopped the run immediately rather than keep sending work to an exhausted Worker.

| League event DD | Event ID | REST/MCP | Outcome |
|---|---|---|---|
| NBA | 401910207 | 200/200 | MATCH |
| NFL | 401873146 | 200/200 | MATCH |
| NHL | 401893012 | 200/200 | MATCH |
| MLB | 401897386 | 200/200 | MATCH |
| WNBA | 401857080 | 200/200 | MATCH |
| NCAAF | 401874423 | 200/200 | MATCH |
| NCAAM | 401909692 | 200/200 | MATCH |
| NCAAV | 401933362 | 200/200 | MATCH |
| EPL | 401878736 | 200/200 | MATCH |
| Champions | 401915367 | 503/200 | UNAVAILABLE |
| Serie A | 401874836 | not run/503 | UNAVAILABLE |
| La Liga | 401882764 | not run/503 | UNAVAILABLE |

Current matrix by unique input (do not combine with historical Dec 28 results):

| Contract | MATCH | UNAVAILABLE | NOT RUN | Total |
|---|---:|---:|---:|---:|
| Event Deep Dive | 9 | 3 | 4 | 16 |
| Team Deep Dive | 8 | 0 | 8 | 16 |
| Standard matchup | 6 | 0 | 2 | 8 |
| Total | 23 | 3 | 14 | 40 |

27 actual validator attempts for 26 unique inputs including one inconclusive DATA_CHANGED and its separate successful confirmation. Exact prior-failure retest and MLB confirmation results are in the [JSON evidence](production-reliability-2026-12-30.json). For the interrupted second run only the emitted per-case status, HTTP codes and start timestamps were retained; raw result summaries were not preserved after stopping the executing cell. No fabricated request/snapshot identifiers. All successful Deep Dives are partial coverage by contract. The DevOps validator stops on failed MCP and does not call REST in that case.

## CPU exhaustion: confirmed recurrence, measured aggregate CPU

A log query using the exact message "Worker exceeded CPU time limit" and exact Worker service found 16 log entries in the Dec 28 failure window (positive control, not 16 independent invocations); 0 entries after cron cleanup through 20:26:58 UTC Dec 30. The subsequent three consecutive event DD failures correlate with these distinct platform exceptions on active version:

| Start UTC | Exception UTC | Path |
|---|---|---|
| 20:28:33.960 | 20:28:34.539 | GET /api/games/deep-dive |
| 20:28:40.124 | 20:28:40.462 | POST /mcp |
| 20:28:46.195 | 20:28:46.471 | POST /mcp |

Cloudflare GraphQL Analytics `workersInvocationsAdaptive` by script and status provides an independent resource-exhaustion count and CPU-time quantiles. Schema introspection verifies CPU quantiles are microseconds; converted to milliseconds here. These are adaptive, aggregate measurements covering **all Worker invocations** (including token, health, and other users), not individual route or request CPU times, nor the configured quota.

| UTC window | Outcome | Requests | CPU p50 ms | CPU p99 ms |
|---|---|---:|---:|---:|
| Dec 28 19:36:55–19:43:10 | exceededResources | 15 | 19.028 | 677.902 |
| Dec 28 19:36:55–19:43:10 | success | 103 | 29.473 | 669.637 |
| Dec 28 19:54:20–Dec 30 20:23:35 | success | 184 | 3.020 | 272.487 |
| Dec 30 20:23:35–20:29:15 | exceededResources | 3 | 18.950 | 37.901 |
| Dec 30 20:23:35–20:29:15 | success | 88 | 33.325 | 302.867 |

The two original script exceptions and two nonresource script exceptions in the pre-repeat interval are distinct statuses; details in JSON. Aggregated samples and individual log entries can differ. Actual account subscription/CPU budget still unknown (no version limit returned, separate billing scope denied previously). The cron removal was appropriate but **did not remediate CPU exhaustion**. Do not conflate provider waiting/wall duration with active CPU, infer a fixed CPU cap from percentiles, or change billing without approval.

Production profile endpoint returned an actual 101-byte pprof capture. Decoded five-second sample: sole stack (root)/(idle), 1 ms sample period, no application frame. This capture did not observe a relevant active isolate even with the bounded MLB repeat; it cannot locate a production hotspot. No more load or profile attempts following the recurrence.

## ESPN provider reliability

After merge the NCAAM standard event 401909692 returned MCP HTTP 200 with a tool error, REST not attempted. Cloudflare logs correlate the same application request ID `38692be3-cda4-4477-99ab-df2c5399929a` to provider_result, ESPN HTTP 403, provider_error, at 20:20:12.900 UTC; OAuth HTTP 200. For the standard shared analysis path the required event summary is the fatal upstream HTTP fetch; standings/injuries/schedule fetch errors have separate partial-history semantics. No evidence of a persistent denial, access entitlement issue, or causal relationship to CPU exhaustion. The exact NCAAM standard repeat and installed connector both matched; the event DD also matched. One provider 403 event was logged from cron removal through 20:23:00 UTC. No provider errors or MCP RPC/tool errors in the targeted retest window through 20:26:58 UTC (before the later platform failures).

The new tests explicitly use a synthetic 403 summary (502 response with typed provider HTTP 403, one upstream call, no snapshot) and a synthetic 403 schedule (partial history, no fabricated games, no retries). Do not retry or circumvent persistent upstream 401/403 or invent replacement data.

## Reproducible offline diagnostic harness (no runtime code change)

From apps/web, with Node 24:

```sh
node --experimental-strip-types --test scripts/profile-analysis.test.mjs
node --experimental-strip-types scripts/profile-analysis.mjs 7
# Optional local V8 sample profile (keep artifacts outside repository):
node --experimental-strip-types --cpu-prof --cpu-prof-dir=/tmp scripts/profile-analysis.mjs 10
```

Three actual shared-service cases execute against a deterministic, entirely synthetic in-memory ESPN-shaped fetcher: NCAAM standard, Champions event DD, EPL team DD. Compact vs padded variants have identical normalized inputs, reports, snapshot identities and applicable fingerprints. Extra nested unused metadata raises byte volume while each response stays below the existing Web analysis cap. Fixtures are serialized before timing; recorded process CPU includes Node/GC/fixture Response overhead, does not represent actual provider byte sizes or the Cloudflare CPU quota. Tests assert semantics, not timing thresholds. No URLs leave the process.

Local Node 24.24.0, 7 measured iterations per variant (one warmup), median process CPU; final script results:

| Case | Compact total bytes | Padded total bytes | Compact CPU ms | Padded CPU ms |
|---|---:|---:|---:|---:|
| NCAAM standard | 78,785 | 5,366,788 | 2.234 | 46.919 |
| Champions event | 78,624 | 5,366,627 | 1.879 | 31.402 |
| EPL teams | 117,650 | 8,080,280 | 3.411 | 50.534 |

A separate 10-iteration local V8 profile (before the final stronger full-report assertions) had 1,827 samples; 850 position ticks at shared `espn-service.ts:120` (`JSON.parse(raw)`), plus readLimited/decode and GC. An earlier 2,060-sample run likewise attributed 904 self samples to fetchEspnJson. This is measured evidence of the **synthetic input parsing** candidate, not proof of the production hotspot. A production frame capture and actual safe upstream byte/route measurements remain needed before altering parsing, upstream queries, or history coverage.

Local test: all 3 new tests PASS on source modules copied verbatim from main, no dependency install or full repo checkout; no full build or Playwright run locally. Full CI regression and build required for this draft. Existing regression command discovers scripts/**/*.test.*; no CI suppression. No production preview of the harness is necessary because it is not shipped as Worker code.

## Next gates

1. Verify the actual plan and effective CPU limit for the active Worker version; do not purchase or increase limits until owner approves.
2. Obtain per-invocation CPU/time and safe route/byte measurements; use a dedicated preview with owner-approved observability or a time-boxed owner-approved invocation-log capture (query redaction, access/cost review, restore previous settings). Cloudflare logs/traces may incur cost; no live logging/config change in this PR. The GraphQL analytics and fixture profile now provide a baseline.
3. Compare safe provider projection/pagination or parse-path optimization against the current fixtures and real responses. Do not weaken bounds, silently discard needed history or change report snapshots/model just to reduce CPU.
4. Repeat the three new unavailable cases, then all remaining representative inputs under an approved fix and verify installed connector/browser acceptance. R2 and owner approval pending; keep #117 open. No merge or deployment.

References: [Cloudflare GraphQL Workers metrics](https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-workers-metrics/), [production profiling](https://developers.cloudflare.com/workers/observability/profiling-in-production/), [Worker limits](https://developers.cloudflare.com/workers/platform/limits/), [invocation logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/).
