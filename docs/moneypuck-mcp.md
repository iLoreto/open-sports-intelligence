# MP-MCP — first independent provider service

MoneyPuck-only, separate from ESPN, the web application and all prediction markets.
Two independently deployable Cloudflare Workers share a private R2 bucket.

- Harvester: private scheduled handler, 12:00 UTC nightly (4 AM PST / 5 AM PDT), at most one attempted download set per 24 hours during normal seed/scheduled operation, no public trigger. Current season rolls over July 1 UTC.
- R2: raw CSV plus projected JSON for teams, skaters, goalies and lines; immutable versioned keys, current.json updated only after all four validate and persist. A failed run leaves last successful snapshot available. Retain previous snapshots; set a lifecycle/cleanup policy that never deletes the currently referenced snapshot. No public bucket.
- MCP: reads snapshot manifest and projected JSON only. No upstream fetch, market functionality or write operation. Ten read-only tools for teams, xG, skaters, goalies, special teams, comparisons dataset status, historical forward lines, defensive pairings and exact-ID line comparison. Line rows preserve the provider's concatenated string lineId and name; these are historical combinations, never confirmed current lineups. The source is https://moneypuck.com/moneypuck/playerData/seasonSummary/2026/regular/lines.csv (season rolls automatically). Compare with official lineups in deep analysis, report shared ice time and never fabricate missing combinations. Data source attribution and freshness accompany output; stale after 36 hours or season mismatch. These are season-to-date data, not live stats or official PP/PK success percentages.

## Status and prerequisites
The nightly harvester was not found on the inspected main branch or by branch-name search. This implementation provides a replacement candidate, not evidence that an existing external job is absent. Before enabling the cron, locate/disable any duplicate harvester. Existing web MoneyPuck adapter still fetches upstream with a 10-minute cache; migrate it to cached data in a separately reviewed change if eliminating all on-demand site requests is required.

MoneyPuck's published data page (https://moneypuck.com/data.htm) permits non-commercial use and requires attribution, and requests contact for other purposes. Confirm rights for public API access and redistribution before enabling access. Do not commit harvested datasets to GitHub. The skater and goalie URL patterns and expected CSV columns must be verified against the published current-season files in preview. CPU and memory consumption of parsing must be measured on the chosen Workers plan. This initial adapter is native TypeScript, with no external MCP SDK dependency; client/protocol conformance remains a release gate.

## Setup (operator only, after review)
From apps/web, use the installed Wrangler CLI:
- npx wrangler r2 bucket create moneypuck-data (only if not already provisioned; keep private)
- npx wrangler deploy --config ../moneypuck-harvester/wrangler.jsonc (enables cron; first check duplicate schedules and rights)
- npx wrangler deploy --config ../moneypuck-mcp/wrangler.jsonc (disabled public route/access by default)
- For an empty bucket, use the approved private release workflow below instead of manually deploying first. Verify initial successful harvest and all source URLs, manifest, counts, actual schema, and timestamp. Test with a local/private MCP client using PUBLIC_ACCESS=enabled only in an approved test environment. Configure Cloudflare rate limits and decide whether a read-only R2 credential or service binding should replace the direct bucket binding (the current binding can write at platform level, but MCP code and types only read).
- Following licensing, protocol testing and owner approval, enable a public route and PUBLIC_ACCESS=enabled. Connect using deployed /mcp URL in an eligible ChatGPT environment or submit a ChatGPT app. Deployment does not automatically install the app.

## Snapshot compatibility
This release requires four datasets in the manifest. Deploy before the first seed; a legacy three-dataset snapshot fails closed and requires a separately reviewed migration respecting the 24-hour download budget. No raw provider data is committed.

## Test
Run node --experimental-strip-types --test apps/moneypuck-core/integration.test.ts at repository root. CI runs tests and Worker typecheck; no automatic deployment.

## SP0 private release procedure (#162)

Owner reported no MoneyPuck Cloudflare infrastructure on December 9, 2026. Source presence is not proof of deployment. The private release workflow (.github/workflows/moneypuck-release.yml) runs fixture tests and dry-run bundles on relevant PRs; it never deploys on push or PR. After green CI, independent R2 review and owner-approved merge:

1. Confirm permitted use of MoneyPuck CSVs (see #123), verify the four current-season file URLs/schema with an authorized sample, check Worker plan limits and confirm no duplicate harvester. Do not proceed without these checks. The provider permits non-commercial use with attribution; contact the provider for other purposes.
2. Configure GitHub environment `moneypuck-private` with owner approval rules and scoped secrets `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` (Workers scripts/schedules and R2 access for this account only). Never commit credentials or make the bucket public.
3. The owner runs **MoneyPuck private release** from main, chooses `bootstrap` only if the bucket does not exist (otherwise `redeploy`), and enters `APPROVE-PRIVATE-MONEYPUCK` to confirm the preceding checks and private deployment. The job verifies the private config, creates the bucket only in bootstrap, seeds an empty bucket before deploying either Worker, deploys both Workers and checks the cron through Cloudflare. Do not rerun bootstrap after bucket creation; use redeploy if the first deployment failed partway.
4. Bootstrap/redeploy immediately verifies the initial (or already existing) snapshot and all ten cached queries. Use `verify` any time for a read-only repeat. It checks the actual remote manifest freshness, source URLs, raw and projected data sizes/counts/content, and all ten cached analytics queries against the same pinned snapshot. It does not fetch MoneyPuck again. If no manifest exists or any validation fails, inspect harvester logs and correct the problem before declaring it operational. The verify job checks the query layer, not a deployed public MCP transport.
   The seed uses the same bounded harvest and schema validator as the cron. No public endpoint or CSV files in GitHub. If a manifest exists, redeploy does not fetch upstream; if the harvester already exists without a manifest, seeding fails closed to avoid overlapping jobs. GitHub environment concurrency serializes release jobs; do not run manual uploads or other harvesters concurrently. An attempt marker is written before upstream requests, including failed attempts; retries within 24 hours are refused, and the next 12:00 UTC scheduled run may be skipped after an afternoon seed. A snapshot can briefly become stale (>36h) before the following cron; stale status must remain visible. Cron replays for the same UTC date use conditional R2 creation. No claim of a distributed lock against unrelated manual harvesters.
5. Record the workflow run URL, successful harvest timestamp, counts, cron evidence, runtime resource usage and remaining risks in #162. Review R2 public-access settings and retain previous snapshots. For rollback, use Cloudflare Worker version history with owner approval; disable the cron if necessary rather than deleting the last good snapshot. A failed harvest must not replace the manifest.
6. Public MCP activation, authentication/rate limits, live MCP protocol smoke testing, installed ChatGPT acceptance and API/MCP parity (#128) are separate owner-approved release gates. This workflow deliberately deploys with PUBLIC_ACCESS disabled and no public route. Do not close #162 on private deployment alone.

Reference: https://developers.cloudflare.com/workers/wrangler/commands/r2/ and https://moneypuck.com/data.htm.
