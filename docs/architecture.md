# Architecture — Sports Radar web and MCP

## Current versus target (December 9, 2026)

Current main includes the Angular/Worker portal and general ESPN /mcp adapter. The general MCP works in ChatGPT but still fetches raw ESPN JSON independently of the portal. Dedicated soccer/basketball/tennis/MoneyPuck MCP source exists; deployment and installation are separate checks. Do not describe planned parity as complete.

Target architecture (epic #106, engineering #107):

```text
Angular web portal -> Worker HTTP API  --+
ChatGPT -> general/dedicated MCP        --+-> shared service contracts
                                              -> entitlement checks (future)
                                              -> shared normalization/cache
                                              -> sport-specific analytics
                                              -> permitted upstream providers
```

Both access paths must enforce identical server-side entitlements for protected operations. Given the same request, data snapshot, cutoff and model version, API and MCP must produce equivalent normalized statistics and analysis. Transport code must not duplicate provider/analytics logic. Start with #116 and #117; payloads #118, typed errors #119, regression #120, premium #115. See [AGENTS.md](../AGENTS.md) for DTRD and release gates.

## Module map

| Module | Current responsibility |
|---|---|
| apps/web | Angular portal, Worker /api and general /mcp |
| apps/sports-mcp-core | Shared MCP transport and team-service logic |
| apps/soccer-mcp | Dedicated soccer connector |
| apps/basketball-mcp | Dedicated basketball connector |
| apps/tennis-mcp | Dedicated tennis connector |
| apps/moneypuck-core | Shared hockey data services |
| apps/moneypuck-mcp | Dedicated hockey analytics connector |

NFL, MLB, UFC and boxing dedicated connectors are proposed. Preserve existing working API routes while extracting shared services.

## Market research integrations

Kalshi and Novig are separate providers. Current Kalshi scanner uses explicit manual requests. The Live Monitor and its ticket-image import are retired; old bookmarks display a notice and /api/live-monitor/* returns HTTP 410. Current /api/markets/scan?provider=novig returns HTTP 501 until a verified, permitted adapter is implemented. No synthetic fallback quotes. Keep market prices separate from independent sports analysis.

## Request flow

```text
GitHub main --push/merge--> Cloudflare Workers Git deployment
                              |
                              +-- Angular static application
                              +-- Worker /api/* endpoints

User selects provider + ask range
  -> clicks Scan
  -> POST /api/markets/scan
  -> bounded Kalshi public event/market requests
  -> optional short-lived shared scan cache
  -> result, source freshness, and partial-coverage warnings
```

**There is no background market scanner.** Cloudflare Git deployments can occur automatically, but market data is retrieved only on explicit scan requests. The browser must not be described as polling every 30 minutes.

## API and data sources

- `POST /api/markets/scan`: explicit manual scan. Kalshi supported; Novig not configured. Bounded upstream pagination means coverage may be incomplete.
- `GET /api/health`: includes `backgroundScanning: false`.
- NBA team comparison: public ESPN team schedules, with completed-game normalization and coverage limitations.
- Portal tennis comparison: provider not configured; return a clear unavailable status. General ESPN MCP tennis scoreboards are partially functional; see [MCP QA](espn-api/mcp.md).

The tracked Worker configuration declares static assets and an entrypoint; no scheduled market-scanning cron or D1 history binding is promised. Shared manual-scan caching is separate from history (see [cache guide](shared-scan-cache.md)).

## Removed legacy design

Earlier phases proposed a 30-minute browser refresh, scheduled Cloudflare sampling, D1 `radar_scans`/`market_history` tables, and 24-hour history charts. **Those descriptions are historical design notes, not current features.** The application no longer promises automatic refresh or 30-minute historical tracking. Legacy migration files may remain in Git history or the repository for reference; their presence does not mean collection is running.

A provider's previous-price value is not a timestamped 30-minute delta. A shared response cache is an efficiency mechanism, not a periodic recorder.

## Multi-developer change control

Create new branches from the current remote `main`; avoid stale PR branches and direct pushes to production. Review current source and documentation before changing contracts. Keep PRs focused, run build/typecheck and relevant tests, check GitHub Actions, and refresh the PR branch when other developers merge changes. A successful build is not proof that a live external API is returning valid data; production smoke checks must exercise actual deployed endpoints.

## Security and correctness

- Read-only public research, no order placement or account integration.
- No secrets in source control.
- Normalize and validate upstream data; surface unavailable providers and partial results.
- No fabricated market history, forecasts, or unsupported completeness claims.
