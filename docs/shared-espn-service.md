# Shared ESPN service migration — #116 / #117

## Phase 1: scoreboard and general MCP provider transport

The general gateway's six ESPN data operations now delegate to `apps/sports-mcp-core/espn-service.ts`. The existing web live-monitor scores route calls the same scoreboard operation for NBA, NHL and the internal Nations League alias. No new routes, public data policy changes, MCP tools, schema names, or OAuth modifications. General MCP retains its response envelope and seven tool definitions; private MoneyPuck dispatch stays untouched. Web retains its aggregate source, date, and per-league events/error envelope; additive per-league source, fetch time and coverage are supplied. Strict calendar validation now applies to the monitor. Both paths use the established MCP 512 KiB ceiling, 12-second timeout and manual redirect rejection. This newly bounds monitor reads; an oversized result becomes an explicit per-league failure rather than an invented score. Large payload remediation belongs to #118.

Frozen fixture tests exercise the actual Worker web and authorized MCP handlers for NBA/NHL event equality, source and coverage equality, 12 advertised scoreboard/schedule mappings, partial and total failures, bad dates and internal alias isolation. Independent calls have separate retrieval timestamps; equal fixtures do not establish live snapshot or cache equivalence. Tests do not establish that all league provider endpoints are currently healthy.

## Remaining work

Migrate portal trajectory, scanner, matchup/deep-dive, dedicated sport MCPs and MoneyPuck portal adapter to shared services without changing their domain semantics. Unify normalized analytical contracts, source/freshness/snapshot/model versions and shared cache (#121), then verify API/MCP parity across leagues. #116/#117 stay open until complete. No Novig changes. Do not treat a fixture pass as installed ChatGPT or production acceptance. DTRD, CI, independent R2 review and owner approval required.
