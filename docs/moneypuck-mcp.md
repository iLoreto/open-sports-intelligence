# MP-MCP — first independent provider service

MoneyPuck-only, separate from ESPN, the web application and all prediction markets.
Two independently deployable Cloudflare Workers share a private R2 bucket.

- Harvester: private scheduled handler, 12:00 UTC nightly (4 AM PST / 5 AM PDT), three season-summary CSV requests per successful run, no public trigger. Current season rolls over July 1 UTC.
- R2: raw CSV plus projected JSON for teams, skaters and goalies; immutable versioned keys, current.json updated only after all three validate and persist. A failed run leaves last successful snapshot available. Retain previous snapshots; set a lifecycle/cleanup policy that never deletes the currently referenced snapshot. No public bucket.
- MCP: reads snapshot manifest and projected JSON only. No upstream fetch, market functionality or write operation. Seven read-only tools for teams, xG, skaters, goalies, special teams, comparisons and dataset status. Data source attribution and freshness accompany output; stale after 36 hours or season mismatch. These are season-to-date data, not live stats or official PP/PK success percentages.

## Status and prerequisites
The nightly harvester was not found on the inspected main branch or by branch-name search. This implementation provides a replacement candidate, not evidence that an existing external job is absent. Before enabling the cron, locate/disable any duplicate harvester. Existing web MoneyPuck adapter still fetches upstream with a 10-minute cache; migrate it to cached data in a separately reviewed change if eliminating all on-demand site requests is required.

MoneyPuck's published data page (https://moneypuck.com/data.htm) permits non-commercial use and requires attribution, and requests contact for other purposes. Confirm rights for public API access and redistribution before enabling access. Do not commit harvested datasets to GitHub. The skater and goalie URL patterns and expected CSV columns must be verified against the published current-season files in preview. CPU and memory consumption of parsing must be measured on the chosen Workers plan. This initial adapter is native TypeScript, with no external MCP SDK dependency; client/protocol conformance remains a release gate.

## Setup (operator only, after review)
From apps/web, use the installed Wrangler CLI:
- npx wrangler r2 bucket create moneypuck-data (only if not already provisioned; keep private)
- npx wrangler deploy --config ../moneypuck-harvester/wrangler.jsonc (enables cron; first check duplicate schedules and rights)
- npx wrangler deploy --config ../moneypuck-mcp/wrangler.jsonc (disabled public route/access by default)
- Verify initial successful harvest and all source URLs, manifest, counts, actual schema, and timestamp. Test with a local/private MCP client using PUBLIC_ACCESS=enabled only in an approved test environment. Configure Cloudflare rate limits and decide whether a read-only R2 credential or service binding should replace the direct bucket binding (the current binding can write at platform level, but MCP code and types only read).
- Following licensing, protocol testing and owner approval, enable a public route and PUBLIC_ACCESS=enabled. Connect using deployed /mcp URL in an eligible ChatGPT environment or submit a ChatGPT app. Deployment does not automatically install the app.

## Test
Run node --experimental-strip-types --test apps/moneypuck-core/integration.test.ts at repository root. CI runs tests and Worker typecheck; no automatic deployment.
