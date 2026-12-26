# Sports Radar MCP — authenticated read-only integration (candidate)

Historical baseline: the public general Sports Radar MCP route was successfully called from an installed ChatGPT connector on December 9, 2026. PR #172 changes this same URL to require OAuth for every tool; the existing no-auth connection will stop working on deployment until reconnected. No anonymous MCP tools remain:

https://open-sports-intelligence.iloreto97.workers.dev/mcp

This endpoint is intended for server-to-server MCP clients. It uses stateless JSON responses over Streamable HTTP, supporting the 2025-03-26, 2025-06-18 and 2025-11-25 protocol versions. No SSE GET stream or session persistence is required. ChatGPT interoperability was verified on December 9, 2026; newer protocol-version conformance has not been independently established. The implementation uses native Worker APIs rather than an SDK dependency; replace or extend it with the official SDK if conformance testing requires it.

## Tools

- get_scoreboard / get_schedule: league and date (YYYYMMDD)
- get_game_stats: league and ESPN eventId; for UFC only, also supply the league-local scoreboard date (YYYYMMDD) and a card ID or nested bout ID from get_scoreboard.
- get_injuries / get_standings: league
- get_team_stats: league and ESPN teamId
- get_health: supported leagues and transport metadata (not a live provider probe)

Leagues: nba, wnba, nfl, nhl, mlb, atp, wta, epl, champions, seriea, laliga, ufc. ESPN endpoint support and schemas vary. ATP and WTA do not guarantee Challenger/ITF coverage. No fabricated scores, no market/order execution, no credentials, no arbitrary URL proxy. Errors are returned explicitly. Sources and retrieval timestamps are included with provider results. Raw upstream data is not normalized; the response is capped at 512 KiB upstream.

## Production QA baseline — December 9, 2026

All seven general MCP tools and 12 advertised leagues were exercised through ChatGPT. Health, live UEFA Champions League scoreboards and game summaries succeeded. Ten leagues passed representative scoreboard/schedule requests; ATP/WTA smaller requests worked but Grand Slam dates failed. NBA/NFL/NHL/MLB injury requests and NFL/MLB summaries returned generic upstream errors. The 512 KiB upstream cap is a suspected cause, not conclusively isolated. ATP/WTA individual summary calls returned HTTP 400; UFC card and fight summaries returned HTTP 404 despite scoreboard success. Soccer injury collections were empty; tennis/UFC injuries and standings lacked usable data. Sample WNBA/MLB team details lacked records. Empty results do not prove absence. Dedicated sport MCPs were not independently exercised in this audit.

Track #106/#107, shared services #116, parity #117, payload normalization #118, typed errors #119 and regression #120. Sport epics and individual league acceptance tickets are linked in #106. The target is API/MCP parity with common analysis, source provenance, timestamps, bounded outputs and future server-side premium entitlements. The Sports Radar OAuth gateway authorizes sports research, not subscriber entitlements; future premium-only services require their own approved policy and checks. Refer to [AGENTS.md](../../AGENTS.md).

## Smoke tests after deployment
The canonical OAuth resource is the fixed production `/mcp` URL. Before enabling, verify requests to that URL fail closed with 503. After owner-approved configuration, use an unauthenticated POST initialize to verify a 401 Bearer challenge, then fetch the advertised protected-resource metadata and authorization-server discovery document. Use an OAuth-capable MCP client or reconnect the existing Sports Radar plugin via CIMD to test actual GitHub authentication from multiple accounts, initialization, discovery, all configured sports tools, and invalid/expired/revoked credentials. Do not place credentials in shell history, logs, source, or plugin archives. Test ESPN and MoneyPuck separately; cached query checks are not live RPC checks. No-auth smoke clients (including existing DevOps scoreboard smoke tool) must be migrated; do not reopen public MCP as a workaround. Public /health returns status only.

## Release gates

1. Run `npm run typecheck:worker` and `npm run test:scanner` from apps/web. Existing Worker integration tests include MCP tests.
2. Test the preview with an MCP client/Inspector; verify initialization, tools/list, tool calls, error handling and unsupported versions. Verify representative live endpoints for each advertised sport.
3. Add Cloudflare rate limits appropriate to upstream terms and traffic before enabling broad public access. Origin checks, timeouts and size bounds do not replace rate limiting. Browser cross-origin clients are not supported by this initial adapter.
4. Verify ESPN terms/data licensing, app privacy disclosures and publishing requirements. ESPN interfaces are unofficial and coverage is not guaranteed.
5. Obtain review and owner approval; merge and deploy through the established process.
6. Connect and verify the deployed MCP server in eligible ChatGPT developer mode or submit via the Apps SDK publishing process. A deployed MCP endpoint alone is not an installed or approved ChatGPT app.

References: https://modelcontextprotocol.io/specification/2025-11-25/basic/transports and https://developers.openai.com/apps-sdk/.

## GitHub-authenticated Sports Radar OAuth (#122 / #128, candidate revision)

The owner-directed policy is one access level for all successfully authenticated GitHub accounts using this Sports Radar plugin. There is no ChatGPT plan check, user allowlist, free tier, extra flag or repository membership requirement. Every account receives its own verified numeric GitHub user ID and the same `sports:read` grant and tool discovery/dispatch (currently 22 configured tools, including ESPN, market scans, UFCStats, and cached MoneyPuck). Existing owner grants remain valid. No GitHub repository permissions, DevOps tools, secret access, transactions, or administrator permissions are granted. Provider-specific availability, request bounds, attribution, cache freshness, storage and feature gates remain unchanged.

1. Use the existing OAuth app and existing canonical https://open-sports-intelligence.iloreto97.workers.dev/mcp resource; no new OAuth app, secrets, bindings or variables needed. GitHub is used only for `read:user` identity. The existing exact ChatGPT CIMD client/callback, PKCE, approved scope and validated resource audience are still enforced.
2. After review and deployment through DTRD, leave existing correctly configured `MONEYPUCK_GATEWAY_ACCESS=enabled` unchanged. The existing gateway disable switch still fails closed. Do not create `SPORTS_FREE_ACCESS` or grant GitHub collaborators.
3. Test anonymous/forged/expired/revoked credentials, then connect the existing plugin through OAuth using two independent GitHub accounts. Each must see the same tool set and be able to call ESPN, MoneyPuck, manual market scanning and UFCStats when the respective provider is available. Test real results separately from mocked/fixture tests.
4. The personal plugin is still distributed separately by its creator. ChatGPT-side installation/connection eligibility is separate from Sports Radar's policy; the Worker does not inspect or require a paid ChatGPT plan. No public directory publication is implied. Broader provider redistribution review and scale/abuse controls (#124) remain separate; keep existing source attribution, daily fetch budgets and provider limitations.
5. If a rollout fails, disable the existing gateway flag to stop MCP access immediately and revoke grants via the approved OAuth procedure; do not rotate credentials unless compromised. Portal /api/* authentication and future premium entitlements are separate from this MCP change.

Implementation uses pinned @cloudflare/workers-oauth-provider 1.4.2, the established DevOps consent and PKCE pattern adapted without repository scopes, fixed audience and exact client checks in SDK-validated context. Shared auth refactor can follow separately; no provider analytics duplicated. CI tests mock the SDK context and GitHub identity exchange; dry bundle is not proof of live OAuth or RPC.

Owner explicitly approved removing public ESPN MCP compatibility on December 9. This is a deliberate breaking authentication change. Existing no-auth ChatGPT and DevOps clients will need reconnect/migration; do not claim portal/API lockdown until browser authentication and server-side entitlement tests are complete.

## Explicit OAuth tool descriptors
All seven ESPN and ten MoneyPuck tool descriptors in the authenticated gateway advertise `_meta.securitySchemes: [{type:'oauth2',scopes:['sports:read']}]`. This matches OpenAI's authentication guidance (https://developers.openai.com/plugins/build/auth). No anonymous discovery or tool execution is introduced. Existing no-auth plugin refresh can still fail before listing; use an OAuth/CIMD-configured connection at the same resource. A metadata patch alone cannot change the installed connection's authentication mode. As verified by the owner, both production discovery documents return the expected canonical resource, issuer, scope, S256 PKCE and CIMD support. Actual owner login and tool discovery remain pending. Do not change Cloudflare secrets or create a new provider service to fix a client configuration problem.

## Production gateway configuration persistence
`MONEYPUCK_GATEWAY_ACCESS` is an owner-managed Worker variable, intentionally omitted from tracked `vars`; `keep_vars: true` preserves dashboard-managed variables. Missing, disabled, or incomplete configuration still fails closed. Never replace the owner decision with a tracked enabled default. After an approved rollout, check the active Worker version's flag, OAuth secret presence (names only), OAUTH_KV and MONEYPUCK_MCP bindings, then validate both discovery documents, the unauthenticated 401 challenge, and authenticated health/ESPN/MoneyPuck calls from ChatGPT. A public /health 200 or green CI alone does not establish MCP readiness. If 503 persists, inspect active version configuration and Worker logs before changing authorization. Legacy unauthenticated DevOps smoke may correctly get 401 once configured; do not reopen MCP. Do not rotate credentials, reset KV, or reharvest provider data for this configuration fix.

## Beta production diagnostics (#125, first increment)

The canonical web Worker creates a random `X-Sports-Request-Id` for each API, MCP, OAuth and health request, replaces any caller-supplied value, returns it in the response, and passes it internally to the existing gateway. Asset requests are excluded. No user identity, email, GitHub login, token, OAuth state/code, URL/query, arbitrary headers, request/response contents, athlete arguments or thrown exception messages are recorded by our diagnostic events. No event changes authentication or tool entitlements.

In Cloudflare **Workers & Pages → open-sports-intelligence → Observability**, filter application logs by `service = sports-radar`, then by `requestId` from a user-reported response header. Group by `event`, `route`, `provider`, `outcome` or HTTP status to isolate failures. The current beta configuration enables custom Workers Logs with 100% sampling; built-in invocation logging and traces are explicitly disabled and platform query-string redaction enabled to minimize OAuth metadata capture. Review volume, quota, retention and actual redaction behavior after deploy; this is not a new public dashboard, billing meter or user tracker.

| Event | Evidence |
| --- | --- |
| `request` | Fixed route/category, method, provider if known, HTTP status, latency, declared request/response size if supplied, failure layer/code. Unexpected unhandled tracked-route exceptions get a generic 500 and correlation ID. |
| `mcp_rpc` | Fixed JSON-RPC method and recognized tool name only, protocol error code or tool result outcome, exact UTF-8 tool text byte count when applicable. HTTP 200 alone does not mean MCP succeeded. |
| `provider_result` | Known provider and fixed operation, latency, typed ESPN error code/status when available, scanner cache/age/snapshot/partial coverage, UFCStats capture/normalization, MoneyPuck RPC response size and Deep Dive model version where actually known. |
| `oauth_failure` / `oauth_github_redirect` | Existing allowlisted stage/reason or redirect status correlated with the edge ID. |

Missing sizes, metadata or unsupported classifications are null, not invented. An API 502 may be a provider or service failure; the layer is intentionally `upstream_or_service` when we cannot distinguish it. For market scans and Deep Dive, the provider event HTTP status refers to the adapter response; ESPN's typed upstream HTTP code is separately known for MCP reads. No body is consumed for telemetry. Correlation identifies a request, not a user, and does not follow separate browser redirects. Detailed instrumentation of other endpoints, dedicated Workers, alerting/metrics rollups and rate limiting (#124) remain future increments.

After owner review and deployment: verify the dashboard receives the structured fields; call the public health/anonymous MCP challenge, perform an authenticated ESPN and market scan, confirm the request ID is returned and the associated events agree, and use synthetic invalid arguments to verify HTTP 200 JSON-RPC errors are diagnosed. Never use real credentials as test markers. Confirm existing beta user access and that secrets/query strings do not appear in stored logs. See [Cloudflare Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) and [Query Builder](https://developers.cloudflare.com/workers/observability/query-builder/).


## UFC dated card/fight lookup — #139 (candidate)

The installed ChatGPT connector was tested at approximately 2026-12-12 06:34 UTC (December 11, 10:34 PM Pacific): the UFC scoreboard for 20261212 returned card 600061401, with nested competition IDs (e.g. 401936140), athlete IDs, full names, records and status. The historical summary requests for card 600062700 and bout 401938020 reproduced HTTP 404. The candidate uses the already verified dated scoreboard endpoint rather than guessing at another summary URL or following upstream private references.

Example tool arguments after deployment and tool-schema refresh:
- Card: `{"league":"ufc","eventId":"600061401","date":"20261212"}`
- Bout: `{"league":"ufc","eventId":"401936140","date":"20261212"}`

Call get_scoreboard with the event's league-local date first. A card lookup returns its competitions; a bout lookup returns its parent card with only the matching competition. The response retains source and fetchedAt and adds data.matchedIdType (card or bout). Missing, ambiguous or malformed IDs/data produce explicit errors; a missing date now produces actionable guidance rather than a doomed summary request. Non-UFC summary requests keep their existing endpoint; omit date for those leagues. No new auth policy, data provider or payload limit.

This is scoreboard metadata, not verified detailed bout statistics, fighter history, weigh-ins, an independent probability model, a dedicated UFC connector, or active web/API parity. Future, live, historical, empty and error cases require post-deployment validation; historical data and broader feature work remain in #139. Refresh the installed tool schema after approved deployment and retest the historical IDs with date 20261205 and UFC 335 IDs with date 20261212. Never interpret provider-scheduled bout times as guaranteed individual start times.

## UFC fighter intelligence — #139

Phase 2a (#185) was production-tested through the refreshed installed MCP on 2026-12-12 at 19:28 UTC. First multi-date request returned two explicit HTTP 403s and one successful date; a single-date historical retry failed, then the independent scoreboard and full history retry succeeded. The latter returned one completed Oliveira/Holloway bout, 278 whole days since the latest observed scheduled bout timestamp at cutoff, and excluded the scheduled Lopes fight. Duplicate date validation rejected the request. Provider reliability remains open; do not infer a zero career history from a partial sample or retry access denials automatically.

Phase 2b candidate (#186 discovery run 49015919254) confirmed ESPN Core athlete 2504169 as Charles Oliveira (HTTP 200, 3,427 bytes; fields for height, reach, weight, age, DOB, stance and division). Common athlete also returned HTTP 200 and 49 event entries; its history semantics are not yet validated. Common stats returned 404 and gamelog returned filters only.

Candidate get_ufc_fighter_profile accepts {"league":"ufc","athleteId":"2504169"} (Diego Lopes: 4881999). It uses the smaller fixed ESPN Core athlete route, exact ID and full name, bounded fetch and a whitelisted projection of current age, DOB, provider display height/weight/reach, stance, division, association, missingFields, source and fetchedAt. No linked resources fetched or returned. Display weight is not official weigh-in; display units are preserved rather than guessing numeric units. No historical snapshot or independent forecast. Existing OAuth transport and provider restrictions unchanged. Candidate adds one tool (nine general ESPN tools and ten MoneyPuck tools when enabled); refresh installed discovery after deployment. Live CI checks verify both main-event fighter identities and height/reach display fields. Do not claim current profile is suitable for historical model training.

## Uniform beta admission protection (#124, first increment)

Every verified GitHub identity (legacy owner or ordinary user) retains the same existing 22-tool grant and the same temporary request budget. No subscription checks, membership tiers, new flags, allowlists, secrets, GitHub scopes or OAuth settings. The public portal remains public. Login/callback/token exchange, MCP initialization/list/ping/get_health, static data and health endpoints are not subject to these budgets.

| Request admission bucket | Requests per 60 seconds (per Cloudflare location) |
| --- | ---: |
| Verified GitHub identity (MCP), or edge IP (public portal) | 60 |
| Provider family, shared across MCP and web (ESPN, MoneyPuck, UFCStats, Kalshi, Novig) | 120 each |
| Higher-cost action class (Kalshi scan, Novig scan, Deep Dive, UFCStats fighter lookup), shared wherever exposed | 30 each |
| General Worker service, shared across MCP and web | 300 |

Cloudflare Workers Rate Limiting bindings are declared in wrangler.jsonc and require no new dashboard secrets. These are **approximate, location-local admission budgets**, not precise worldwide counters or a billing ledger; they count attempted actions (including cache hits), not actual upstream calls, bytes, costs or concurrent requests. See [Cloudflare Rate Limiting API](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). Per-client keys use a digest of the verified GitHub numeric identity or Cloudflare edge IP with a transport-specific prefix; website users behind the same IP share a client budget, and a missing edge IP shares an anonymous fallback. Digests are pseudonymous. Neither identity, IP, digest, token nor limiter exception is emitted to application logs. Client, provider, heavy (if applicable), then service admission is checked before provider dispatch; partial increments on a later rejection are not rolled back. Existing scan leases/cache/cooldowns, upstream retry/timeout/page limits and UFCStats extraction protection are unchanged.

HTTP API: exhausted bucket returns 429 with Retry-After: 60, code RATE_LIMITED and retryAfterSeconds. Missing, malformed or throwing binding returns 503 with RATE_LIMIT_UNAVAILABLE and the same retry guidance. MCP returns an HTTP 200 JSON-RPC tool result with isError true, equivalent JSON text and Retry-After, not an authentication error. Discovery and health remain usable even in a limiter outage; other provider-bound calls fail closed. A rate_limit diagnostic contains only request correlation, provider, fixed scope, outcome and retry seconds. Wait before retrying; never reconnect merely because a tool hit a temporary budget.

After CI/owner approval: verify Wrangler dry-run and active bindings; confirm live login/discovery, normal ESPN and MoneyPuck reads for owner and beta user, manual market scan if eligible, portal routes and logs. Exercise rejection/recovery using isolated test bindings rather than flooding production. Check actual quota behavior and application diagnostics before adjusting initial engineering ceilings. This first increment does not claim global concurrency protection, per-subrequest quotas, dedicated-Worker coverage, exact usage reconciliation, or commercial tiers; keep #124 open for those engineering items. Do not change membership policy.

## Cross-service regression gate (#120, first increment)

From `apps/web` with Node 24, run `npm run test:regression` before every Sports Radar PR. The Build web workflow uses this same command on every pull request and main push, before typecheck/build. Node's test runner discovers fixture files in the scoped sports directories, so additional `*.test.*` files under those directories are included without editing the workflow. The previous targeted scripts remain available for quick debugging. Existing dedicated MCP workflows, private MoneyPuck release checks, SDK runtime smoke, Worker dry bundle, Angular build and pinned Playwright tests remain enabled.

| Fixture coverage | Scope |
| --- | --- |
| Portal/API, general MCP, OAuth, admission limits, cache, analytics and catalog | `apps/web/worker` |
| Novig public-contract fixtures | `apps/web/scripts` |
| Shared transport/services and basketball, soccer, tennis MCP | `apps/sports-mcp-core`, `apps/basketball-mcp`, `apps/soccer-mcp`, `apps/tennis-mcp` |
| MoneyPuck provider RPC, dataset freshness, harvest/recovery and gateway integration | `apps/moneypuck-core`, `apps/moneypuck-mcp`, `apps/moneypuck-harvester` |

The suite runs offline fixture tests, not the live Novig probe, production smoke or private release operations. It does not use live credentials, initiate provider refreshes or deploy Workers. DevOps MCP has its separate CI and is outside this Sports Radar fixture gate. Node 24 baseline for this candidate: 18 fixture files, 225 tests passing, none skipped. Counts may grow. This keeps cross-module failures (for example the #220/#221 MoneyPuck fixture regression) visible in the main build rather than only in a path-triggered workflow. It does not establish full league/tool or API/MCP parity, independently verified CI or installed beta-account acceptance; those remain tracked in #120 and #117. Verify the separate live checks and review actual CI before merge.

## Deep Dive large-provider CPU regression — #117 (candidate)

On 2026-12-26 21:37–21:41 UTC, direct production REST versus installed Sports Radar MCP checks matched 14 pairs (NBA, NHL, NFL, EPL, WNBA, NCAA football and NCAA volleyball). MLB Dodgers/Yankees (`19`, `10`) and NCAA men's basketball Duke/North Carolina (`150`, `153`), sample 5, returned valid MCP reports but HTTP 503 / Cloudflare Error 1102 on REST, including sequential retries. Cloudflare logs for `/api/teams/deep-dive` at 21:39:46, 21:40:40 and 21:40:52 UTC confirm `Worker exceeded CPU time limit.` The deployed Worker was `c666b41e-840f-47d0-9e6d-fe721571cca0`. DevOps OAuth smoke passed; `verify_analysis_parity` was present in the deployed bundle but not exposed by the installed DevOps connector in that session, so the checks used the two production interfaces directly.

The candidate compacts each schedule and league-wide metadata as soon as it arrives, preserves deterministic duplicate precedence and equal-date ordering, parses each accepted event timestamp once, and selects both team samples and H2H in one bounded pass. The shared byte reader enforces existing ceilings before decoding once with a bounded, geometrically grown buffer. No route, provider query, history season, sample, snapshot/model version, auth, admission budget or Cloudflare CPU/plan setting changes. Invalid normalization still fails the report rather than becoming a falsely partial history; provider fetch failures retain their prior semantics.

New synthetic 5.8 MB MLB and 2.0 MB NCAAM fixture regressions pin the exact snapshot IDs and report fingerprints from main `85d80e3`, verify API/MCP equality, keep older H2H and detect repeated timestamp parsing. On an alternating local Node 24 benchmark, date parsing fell from 3549 to 973 (MLB) and 865 to 241 (NCAAM); whole-request synthetic CPU timings varied and do not prove Cloudflare CPU-budget compliance. The fixture gate cannot reproduce the deployed isolate CPU ceiling. After owner-approved merge/deploy, retry the exact two REST/MCP pairs sequentially, compare snapshot/fingerprint/model/stats, inspect CPU-limit logs, and complete remaining league coverage. If CPU errors persist, profile actual provider input sizes and active account CPU entitlement before a separate, owner-approved capacity or provider retrieval change. Do not close #117 solely on synthetic tests or healthy smoke results.
