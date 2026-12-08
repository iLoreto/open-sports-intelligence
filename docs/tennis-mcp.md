# tennis MCP
Independent read-only Cloudflare Worker, not a replacement for the existing generic ESPN MCP. This branch provides a provider adapter foundation for Deep Dive #98. No paid sports API, no market tools, no model predictions.
 
ATP and WTA only. Tools parse nested tournament singles draws, scores, rankings, match details and candidate player stats, plus recent form and H2H for a caller-selected 1–31 day date window. Results require explicit completion and winner indicators and match-specific dates. No career H2H claim, no doubles, no guaranteed Challenger/ITF coverage, surface histories or complete serve/return statistics. Additional permitted sources are required to reach chat research parity.

## Access and deployment
Public access is deliberately disabled by default (workers_dev and preview_urls false; PUBLIC_ACCESS=disabled). Configure a private test environment first. After CI, owner approval, provider terms/rights review, rate limits, client interoperability checks and live endpoint verification, publish only approved data. No automatic deploy. The endpoint is /mcp once a hostname is provisioned. A deployed server still needs a ChatGPT connection/app approval.
 
Transport is shared with the other sport-specific Workers via apps/sports-mcp-core. Identical shared files appear in sibling PRs; review and merge one first, then rebase siblings and confirm no divergence. Native stateless Streamable HTTP implementation supports the 2025-03-26, 2025-06-18 and 2025-11-25 protocol versions; SDK/newer version conformance is unverified. Known market fields are removed and only selected provider sections are returned; audit actual payloads before release.
 
## Verification
Run node --experimental-strip-types --test apps/tennis-mcp/index.test.ts at the repository root. CI also typechecks using apps/web TypeScript. Test fixtures are synthetic; no live coverage claim. Confirm all requested endpoint/league combinations in preview, particularly historical completeness and source timestamps. No protected scraping or new paid subscriptions without explicit approval. 
