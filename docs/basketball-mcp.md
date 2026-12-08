# basketball MCP
Independent read-only Cloudflare Worker, not a replacement for the existing generic ESPN MCP. This branch provides a provider adapter foundation for Deep Dive #98. No paid sports API, no market tools, no model predictions.
 
NBA, WNBA, men's and women's NCAA basketball. Tools cover scoreboards, game summaries, available box scores and injuries, rosters, standings, profiles, league statistics, last five/ten and H2H across two seasons. Roster is not confirmation of starters. Possession-based pace and offensive/defensive efficiency need verified box score definitions and a separately validated calculation.

## Access and deployment
Public access is deliberately disabled by default (workers_dev and preview_urls false; PUBLIC_ACCESS=disabled). Configure a private test environment first. After CI, owner approval, provider terms/rights review, rate limits, client interoperability checks and live endpoint verification, publish only approved data. No automatic deploy. The endpoint is /mcp once a hostname is provisioned. A deployed server still needs a ChatGPT connection/app approval.
 
Transport is shared with the other sport-specific Workers via apps/sports-mcp-core. Identical shared files appear in sibling PRs; review and merge one first, then rebase siblings and confirm no divergence. Native stateless Streamable HTTP implementation supports the 2025-03-26, 2025-06-18 and 2025-11-25 protocol versions; SDK/newer version conformance is unverified. Known market fields are removed and only selected provider sections are returned; audit actual payloads before release.
 
## Verification
Run node --experimental-strip-types --test apps/basketball-mcp/index.test.ts at the repository root. CI also typechecks using apps/web TypeScript. Test fixtures are synthetic; no live coverage claim. Confirm all requested endpoint/league combinations in preview, particularly historical completeness and source timestamps. No protected scraping or new paid subscriptions without explicit approval. 
