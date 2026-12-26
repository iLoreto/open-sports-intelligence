# Open Sports Intelligence

**Sports Radar by iLoreto Development** — a read-only sports intelligence and analytics platform with an Angular web portal, Cloudflare APIs, ChatGPT MCP connectors, and Kalshi/Novig market research integrations. Our goal is one shared analysis engine across the web and chat, with future premium services.

Software should make people's lives better, not worse.

**Market scanning is manual only.** No automatic market polling or invented 30-minute price history. The current Kalshi scanner works via the configured adapter; Novig supports verified NBA and NFL full-game winner quotes. See [architecture](docs/architecture.md) and [master roadmap #106](https://github.com/iLoreto/open-sports-intelligence/issues/106).

## Start here — sports fans using ChatGPT

No coding required. Read the [Sports Radar user guide](docs/sports-radar-user-guide.md) to learn what our plugin adds to ChatGPT, which membership and access requirements apply, and try example sports research questions.

## Start here — developers and AI coding assistants

Read [AGENTS.md](AGENTS.md) before making changes. It is the canonical onboarding and development policy for humans, Codex, GitHub Copilot, Claude Code, Gemini CLI, Cursor and other assistants. Follow DTRD (Develop, Test, Review, Deploy), work from current remote main, reference the relevant issue, and obtain R2 review and owner approval before merge/deployment.

## Web API and ChatGPT MCP

The general Sports Radar MCP endpoint is `https://open-sports-intelligence.iloreto97.workers.dev/mcp`. Production ChatGPT QA on December 9, 2026 exercised all seven tools across 12 advertised leagues; connectivity passed but several sport/provider functions remain incomplete. See [MCP contract and QA](docs/espn-api/mcp.md). Dedicated soccer, basketball, tennis and MoneyPuck connector implementations exist in the repository; verify deployment and tool availability separately. Premium MCP entitlements and consolidated API/MCP parity are planned, not fully implemented.

## Current behavior

- Select a provider and explicitly press **Scan** to request a new market snapshot. The scanner calls `POST /api/markets/scan`.
- Kalshi and Novig use the shared manual scanner. Novig supports NBA and NFL full-game winners only; other leagues return HTTP 501 rather than substitute quotes.
- Choose the requested ask-price range in the UI. Scans use bounded Kalshi event/market pagination; results can have partial coverage and are **not** a complete simultaneous snapshot of every market.
- The NBA comparison desk uses ESPN team schedules for completed-game research. The portal's tennis research provider remains unconfigured; the general MCP returns some ATP/WTA scoreboards with documented coverage and payload failures.
- `GET /api/health` reports `backgroundScanning: false`.
- No scheduled 30-minute market history, automatic refresh, or history chart is part of the current scanner workflow. A displayed provider previous price is **not** a measured 30-minute change.
- No trading, orders, accounts, or automated betting.

## Technology

- Angular / TypeScript frontend in `apps/web`
- Cloudflare Worker serving static assets and read-only APIs
- GitHub Actions for build and smoke-test validation
- Cloudflare Git integration for **deployment** on changes to `main`. Automatic *deployment* is separate from market *scanning*; deployments remain automatic, scans do not.

## Local development

```bash
cd apps/web
npm ci
npm run build
npx wrangler dev
```

The Worker must run for `/api/*` routes. Angular's standalone development server does not replace the Worker API.

## Production configuration

Connect the GitHub repository `iLoreto/open-sports-intelligence` to Cloudflare Workers, using branch `main`, root directory `apps/web`, build command `npm run build`, and deploy command `npx wrangler deploy`. The tracked `apps/web/wrangler.jsonc` declares the Worker entrypoint and static assets. It does **not** configure a cron trigger or D1 history binding.

The Worker uses the existing `open-sports-radar` D1 database to share manual league scans across users and price ranges. See the [scan cache deployment guide](docs/shared-scan-cache.md) for initialization and verification.

### Market scanner API

`POST /api/markets/scan?provider=kalshi&min=55&max=70`

This is an explicit, user-initiated operation. The provider and price band are request parameters. The server may reuse a bounded shared snapshot for efficiency; a cache is **not** a background scheduler or a historical archive. Scan freshness, coverage, and provider errors must be represented honestly. `provider=novig` supports only NBA and NFL MONEY contracts (including overtime; NFL final ties settle at 0.500 per outcome, distinct from an FMV void). Asks are the complement of a valid opposing bid (fees excluded); no opposing bid means no ask. Quotes use separate 60-second D1 snapshots per league and a provider-wide rate-limit cooldown. See [Novig catalog](https://docs.novig.com/api/catalog). The authenticated MCP tool `scan_markets` uses the same scanner, with explicit `provider`, `league`, `min`, and `max` arguments. Supported scan leagues: NBA, NFL, NHL, MLB, WNBA, NCAAF, NCAAM, NCAAV, EPL, La Liga, Serie A and Champions League. Soccer scans are limited to individually verified regulation-time winner/draw contracts; NO on a team win is not necessarily the other team's win. No advancement, totals, BTTS, spreads or player markets.

`GET /api/health` reports service health and whether background scanning is enabled.

### NBA and tennis research

The NBA comparison interface retrieves completed NBA games from ESPN's publicly accessible team-schedule feeds. It reports the sample size and partial coverage, and does not claim to have injury, lineup, or player-stat information that was not fetched. ESPN's public JSON endpoints may change. The portal tennis comparison reports an unavailable provider rather than fabricated matches; this is separate from the partially functioning ESPN tennis MCP.

## Data accuracy and limitations

- Market ask prices are quotes, not independently verified win probabilities.
- Pagination and rate limits can prevent full market coverage. Do not describe a bounded scan as the entire book.
- No 30-minute polling, scheduled sample collection, retained 30-minute quote series, or historical-price backfill is promised.
- A cache or a provider's previous-price field does not constitute time-series history.
- All research is informational. There are no account or order-placement endpoints.

## Collaboration and pull requests

Several developers contribute to this repository. Follow [AGENTS.md](AGENTS.md) for the full DTRD policy, including independent R2 review and owner approval. **Always start from the latest remote `main`**, not an old working copy or a previous PR branch. Use a dedicated branch and focused PR; do not push documentation changes directly to `main`. Before requesting merge, compare against the current base, resolve conflicts, run the applicable build/tests, and confirm that no other developer's changes were overwritten. GitHub Actions and Cloudflare preview/production checks should be reviewed separately. Never claim a production smoke test passed unless it was actually run against the deployed endpoint.

See [architecture](docs/architecture.md) for the current request flow and [UFC planning](docs/ufc-radar-plan.md) for future, unimplemented capabilities.

## Roadmap

Track platform and per-league work under [master epic #106](https://github.com/iLoreto/open-sports-intelligence/issues/106) and [engineering epic #107](https://github.com/iLoreto/open-sports-intelligence/issues/107). Priorities: shared API/MCP services and parity, response normalization, typed provider errors, automated regression, sport-specific analytics, verified Novig market-data integration, and future authenticated premium access. Historical tracking or automatic scans are **not active features**; any reintroduction requires a separate design, explicit approval, tests, and updated documentation.

## License

A license will be selected before inviting external contributions.

## Sources

- [Kalshi market data](https://docs.kalshi.com/getting_started/quick_start_market_data)
- [ESPN NBA scoreboard](https://www.espn.com/nba/scoreboard)
- [Cloudflare Workers Git integration](https://developers.cloudflare.com/workers/ci-cd/builds/)

