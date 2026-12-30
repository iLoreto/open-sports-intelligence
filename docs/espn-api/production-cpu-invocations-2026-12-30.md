# #117 — invocation CPU and ESPN payload investigation, December 30, 2026

**Acceptance remains blocked on intermittent resource exhaustion and remaining cross-league cases.** Follow-up to the [previous investigation](production-reliability-2026-12-30.md). This PR adds disabled-by-default diagnostics, not a claimed CPU performance fix, entitlement change, capacity change, or issue closure.

## Verified baseline and bounded production observations

- Main `9f040ea67d988458ed2e3429c8e3336f1da6c041` (merge #237), prior PR and main CI green. Cloudflare build `85f56643-dbc0-4790-90c3-de44b205f6c8` maps active version `a69b9a53-4495-4a70-a83c-eced9d97a578` at 100% to that commit; deployment `e0c2528d-9c3b-4bff-89ff-87a4a31202a8`. The obsolete analysis cron remains absent. Authenticated NBA scoreboard smoke: health/token/scoreboard HTTP 200, six events, backgroundScanning false.
- Billing subscriptions endpoint returned 403 (missing billing:read or billing:write); active version reports standard usage model and no custom limits. Neither proves the account tier or effective per-invocation CPU allowance. No billing changes. CPU profiler returned HTTP 404 / code 10393 (no recent executions) despite bounded successful requests; no production stack capture.
- Initial isolated Champions and Serie A event DD parity checks MATCH. Temporarily enabled first-party invocation logs at script level, 22:28:01.034–22:28:20.919 UTC (14:28 PST). All three previously CPU-exhausted inputs returned API/MCP 200/200 and matching snapshot IDs, report fingerprints, model versions and normalized statistical reports. Request-level CPU and wall results below join application request IDs to platform invocation IDs. These are measurements of individual *successful* invocations (not quotas).

| Event deep dive | Event ID | API CPU ms | MCP CPU ms | API wall ms | MCP wall ms | Result |
|---|---|---:|---:|---:|---:|---|
| Champions | 401915367 | 32 | 45 | 101 | 168 | MATCH |
| Serie A | 401874836 | 36 | 59 | 225 | 410 | MATCH |
| La Liga | 401882764 | 36 | 39 | 276 | 426 | MATCH |

OAuth token CPU / wall (ms): 5/6, 5/6, 1/1; all successful. Analysis invocations 32–59 ms active CPU and 101–426 ms wall. Do not substitute wall time for CPU, extrapolate from three pairs or classify intermittent failures as fixed.

- Temporarily enabled native traces at script level, 22:30:41.199–22:30:56.002 UTC (14:30 PST). Champions and Serie A event pairs MATCH. Retrieved traces cover the two Serie A analysis invocations, with seven ESPN requests each: summary, standings, injuries and four schedules. All 14 upstream spans HTTP 200; neither actual decoded body bytes nor Content-Length was exposed. Trace coverage for Champions was not retrieved. No repeated provider 403 observed in these targeted requests.
- Both short diagnostic windows ended with read-back verification of exact original observability settings: enabled, log persistence and full head sampling retained; invocation logging false, native tracing false, query-string redaction true. No deployed Worker version, auth or billing changes. No broad load rerun.
- [Structured evidence](production-cpu-invocations-2026-12-30.json) contains sanitized validator summaries, correlation IDs, recorded per-invocation values, trace route classes and restoration verification. No credentials, raw headers, raw provider bodies or full upstream URLs.
- The prior matrix on #236 remains 23 MATCH / 3 UNAVAILABLE / 14 NOT RUN. This new targeted retest gives successful confirmations for the three failures, **not** a fresh 40-pair matrix or reliable production acceptance. Installed ChatGPT connector was not exhaustively rerun in this phase.

## Proposed diagnostic, deliberately off by default

The prior synthetic CPU profile attributed 850 of 1,827 sample ticks to `JSON.parse(raw)` for padded inputs. Synthetic payloads are not actual ESPN sizes; the platform's trace does not provide that missing evidence. The new observer measures the existing bounded response stream before decoding and records parse stage boundaries. It emits fixed `analysis_payload` fields: edge-generated request ID, provider, allowlisted route category, request-local read index, stage, bytes actually read, limit bytes, numeric HTTP status. Successful body stages are `body_ready` (before decode), `parse_start`, `parse_end`; malformed JSON emits `parse_error`; `http_error`, `oversize`, `missing_body` have null payload bytes rather than invented measurements. Abrupt termination and transfer/cancellation may leave incomplete or absent stage rows; absence is not proof of a particular hotspot. Platform logging may be incomplete.

Only exact server binding `ANALYSIS_PAYLOAD_DIAGNOSTICS=enabled` plus a valid internal request correlation ID activates it. Binding is intentionally absent from checked-in configuration. Unrelated/dedicated provider reads are unchanged. Full URLs, query strings, team/event IDs, headers, identities, raw content and exception details are never emitted by the probe. No additional upstream reads, body copies, encoding, retries, query modifications, history truncation, rate limit changes or auth changes. Probe callback failures are isolated. Instrumentation can add CPU/logging overhead when enabled; do not compare instrumented and uninstrumented CPU as a controlled benchmark, or leave enabled long-term.

Seven small runtime edits are necessary across the existing shared reader, request diagnostics, normalizer, standard and DD contracts, and both transport entry points. No parallel business logic, model, schema or dependency changes. Two existing regression files gain tests rather than adding another fixture harness.

## Local test and release gates

From apps/web, Node 24.24.0, current main source copied into a local scratch tree with the proposed changes:

```sh
node --experimental-strip-types --test worker/index.test.ts worker/espn-service.test.ts scripts/profile-analysis.test.mjs
```

97 passed, 0 failed, 0 skipped. Fixtures covered standard matchup, event and team Deep Dive, identical normalized results with diagnostics on/off, actual API and authorized MCP adapter dispatches, exact byte counts, correlation, stage ordering, opt-in-only behavior, 403 body not consumed, malformed/oversized bodies, observer exceptions, dedicated profile isolation, and historical regressions. Local full npm build, typecheck, Playwright and actual OAuth runtime not run; required existing CI gates. R2 independent review and owner approval required before merging/deploying.

After approved merge/normal production deployment: verify new version provenance, enable the diagnostic flag only in a bounded approved diagnostic configuration, query by request ID and route class, join actual CPU using invocation logs, then remove the flag and restore observability with read-back. First review single targeted input; stop on resource exhaustion, provider 403, or loss of telemetry. Preserve historical evidence and actual provider input coverage. Verify no residual settings/deploy drift. If bytes and stages implicate a specific reader route, develop and test a measured optimization separately (not an unproven parser change or silent loss of history). Follow through with remaining cross-league matrix and real installed MCP checks; do not close #117 until acceptance is met.

Reference: Cloudflare [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/), [Workers Tracing](https://developers.cloudflare.com/workers/observability/traces/), [Workers limits](https://developers.cloudflare.com/workers/platform/limits/).
