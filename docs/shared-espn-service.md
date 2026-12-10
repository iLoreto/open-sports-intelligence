# Shared ESPN service migration — #116 / #117

## Phase 1: scoreboard and general MCP provider transport

The general gateway's six ESPN data operations now delegate to `apps/sports-mcp-core/espn-service.ts`. The existing web live-monitor scores route calls the same scoreboard operation for NBA, NHL and the internal Nations League alias. No new routes, public data policy changes, MCP tools, schema names, or OAuth modifications. General MCP retains its response envelope and seven tool definitions; private MoneyPuck dispatch stays untouched. Web retains its aggregate source, date, and per-league events/error envelope; additive per-league source, fetch time and coverage are supplied. Strict calendar validation now applies to the monitor. Both paths use the established MCP 512 KiB ceiling, 12-second timeout and manual redirect rejection. This newly bounds monitor reads; an oversized result becomes an explicit per-league failure rather than an invented score. Large payload remediation belongs to #118.

Frozen fixture tests exercise the actual Worker web and authorized MCP handlers for NBA/NHL event equality, source and coverage equality, 12 advertised scoreboard/schedule mappings, partial and total failures, bad dates and internal alias isolation. Independent calls have separate retrieval timestamps; equal fixtures do not establish live snapshot or cache equivalence. Tests do not establish that all league provider endpoints are currently healthy.

## Remaining work

Migrate portal trajectory, scanner, matchup/deep-dive, dedicated sport MCPs and MoneyPuck portal adapter to shared services without changing their domain semantics. Unify normalized analytical contracts, source/freshness/snapshot/model versions and shared cache (#121), then verify API/MCP parity across leagues. #116/#117 stay open until complete. No Novig changes. Do not treat a fixture pass as installed ChatGPT or production acceptance. DTRD, CI, independent R2 review and owner approval required.


## Phase 2: shared dedicated-provider primitive

General gateway and dedicated basketball, soccer, tennis transports use the same host-allowlisted `fetchEspnJson` and bounded reader; calendar date validation is shared. Existing caller-specific policy remains explicit: gateway 512 KiB and manual redirects (non-2xx error), dedicated 1 MiB and redirect error. Dedicated field selection, nested tennis singles normalization, historical logic, error messages and public-access default-off gates are unchanged. Gateway raw response compatibility and OAuth boundary are preserved. These adapters deliberately differ in output projection; frozen tests compare common non-market data and source, not identical raw response envelopes. No new routes, tools, cache, model changes or Live Monitor development. Five new tests in the existing web scanner test suite exercise actual dedicated/general handlers, tennis projection, limits, host allowlist, legacy failures and default-off gates. Remaining: active portal and dedicated analytics convergence, same snapshot/cache and normalized contracts. #116/#117 remain open.

## Live Monitor retirement (#178)
The separate monitor UI and monitor-only API routes are retired. The shared ESPN service remains active in the general and dedicated MCP paths. Tests now compare the service directly with MCP for the former monitor fixture cases; this is not proof of active web/API parity. Active portal migration remains open under #116/#117. Historical phase descriptions above are retained for traceability.
