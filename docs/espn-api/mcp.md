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

Track #106/#107, shared services #116, parity #117, payload normalization #118, typed errors #119 and regression #120. Sport epics and individual league acceptance tickets are linked in #106. The target is API/MCP parity with common analysis, source provenance, timestamps, bounded outputs and future server-side premium entitlements. The owner OAuth candidate is read-only and is not a subscriber entitlement system; do not expose premium data until both access paths enforce entitlement checks. Refer to [AGENTS.md](../../AGENTS.md).

## Smoke tests after deployment
The canonical OAuth resource is the fixed production `/mcp` URL. Before enabling, verify requests to that URL fail closed with 503. After owner-approved configuration, use an unauthenticated POST initialize to verify a 401 Bearer challenge, then fetch the advertised protected-resource metadata and authorization-server discovery document. Use an OAuth-capable MCP client or reconnect the existing Sports Radar plugin via CIMD to test actual owner authentication, initialization, discovery, all 17 read-only tools, invalid/expired/revoked credentials and non-owner denial. Do not place credentials in shell history, logs, source, or plugin archives. Test ESPN and MoneyPuck separately; cached query checks are not live RPC checks. No-auth smoke clients (including existing DevOps scoreboard smoke tool) must be migrated; do not reopen public MCP as a workaround. Public /health returns status only.

## Release gates

1. Run `npm run typecheck:worker` and `npm run test:scanner` from apps/web. Existing Worker integration tests include MCP tests.
2. Test the preview with an MCP client/Inspector; verify initialization, tools/list, tool calls, error handling and unsupported versions. Verify representative live endpoints for each advertised sport.
3. Add Cloudflare rate limits appropriate to upstream terms and traffic before enabling broad public access. Origin checks, timeouts and size bounds do not replace rate limiting. Browser cross-origin clients are not supported by this initial adapter.
4. Verify ESPN terms/data licensing, app privacy disclosures and publishing requirements. ESPN interfaces are unofficial and coverage is not guaranteed.
5. Obtain review and owner approval; merge and deploy through the established process.
6. Connect and verify the deployed MCP server in eligible ChatGPT developer mode or submit via the Apps SDK publishing process. A deployed MCP endpoint alone is not an installed or approved ChatGPT app.

References: https://modelcontextprotocol.io/specification/2025-11-25/basic/transports and https://developers.openai.com/apps-sdk/.

## Owner-only Sports Radar OAuth (candidate, #122 / #128)
All 17 MCP tools require owner OAuth at the existing canonical https://open-sports-intelligence.iloreto97.workers.dev/mcp URL. No /mcp/owner alias or anonymous ESPN discovery/call path. The transport itself rejects requests without a validated internal owner grant. The same plugin is reconnected using OAuth; the temporary static bearer-secret mechanism is removed. The entire MCP fails closed when unconfigured or disabled. Public /health returns minimal status only. Existing portal /api/* data routes are unchanged in this focused PR and remain a separate security/entitlement task under #122; the Angular UI has not yet acquired a browser session. This is owner identity only, not subscription entitlement or redistribution approval.

1. Review #123 provider rights, #124 rate limits and independent R2 security review before enabling. Create a separate GitHub OAuth app named Sports Radar Owner with homepage https://open-sports-intelligence.iloreto97.workers.dev and callback https://open-sports-intelligence.iloreto97.workers.dev/callback. GitHub is used only for read:user identity; exact owner ID/login and exact ChatGPT CIMD client/callback are enforced. Do not reuse DevOps secrets or PATs.
2. In the existing open-sports-intelligence Worker settings, store SPORTS_GITHUB_CLIENT_ID and SPORTS_GITHUB_CLIENT_SECRET as secrets. Never put either in chat, source, plugin archives or client-side code. Verify dedicated OAUTH_KV binding (Wrangler provisions when supported; if it cannot, bind a new namespace only for Sports Radar). Keep MONEYPUCK_GATEWAY_ACCESS disabled until owner approves the access policy and production checks.
3. Verify deployment; enable MONEYPUCK_GATEWAY_ACCESS=enabled only after review. Test /mcp without a valid token refuses discovery AND calls to every tool, including ESPN, and challenges with OAuth metadata; /mcp/owner and other descendants return 404; test discovery, wrong/expired/revoked tokens and non-owner sign-in. Use OAuth/CIMD in the existing Sports Radar plugin connection with the exact owner resource above; no GitHub client credentials in ChatGPT. Refresh tool discovery and test all 17 tools including real MoneyPuck RPC status. Cached offline-import data remains stale; analytics refuse stale data until a successful scheduled refresh.
4. Disable flag to stop all MCP access immediately if a rollout fails; revoke grants in the dedicated OAuth storage using approved operator procedure. Rotate GitHub app credentials if compromised. Full entitlement parity, provider data rights, live lineup coverage, and actual deployed ChatGPT acceptance remain open. No production configuration or identity credentials provisioned by this change.

Implementation uses pinned @cloudflare/workers-oauth-provider 1.4.2, the established DevOps consent and PKCE pattern adapted without repository scopes, fixed audience and exact client checks in SDK-validated context. Shared auth refactor can follow separately; no provider analytics duplicated. CI tests mock the SDK context and GitHub identity exchange; dry bundle is not proof of live OAuth or RPC.

Owner explicitly approved removing public ESPN MCP compatibility on December 9. This is a deliberate breaking authentication change. Existing no-auth ChatGPT and DevOps clients will need reconnect/migration; do not claim portal/API lockdown until browser authentication and server-side entitlement tests are complete.

## Explicit OAuth tool descriptors
All seven ESPN and ten MoneyPuck tool descriptors in the authenticated gateway advertise `_meta.securitySchemes: [{type:'oauth2',scopes:['sports:read']}]`. This matches OpenAI's authentication guidance (https://developers.openai.com/plugins/build/auth). No anonymous discovery or tool execution is introduced. Existing no-auth plugin refresh can still fail before listing; use an OAuth/CIMD-configured connection at the same resource. A metadata patch alone cannot change the installed connection's authentication mode. As verified by the owner, both production discovery documents return the expected canonical resource, issuer, scope, S256 PKCE and CIMD support. Actual owner login and tool discovery remain pending. Do not change Cloudflare secrets or create a new provider service to fix a client configuration problem.

## Production gateway configuration persistence
`MONEYPUCK_GATEWAY_ACCESS` is an owner-managed Worker variable, intentionally omitted from tracked `vars`; `keep_vars: true` preserves dashboard-managed variables. Missing, disabled, or incomplete configuration still fails closed. Never replace the owner decision with a tracked enabled default. After an approved rollout, check the active Worker version's flag, OAuth secret presence (names only), OAUTH_KV and MONEYPUCK_MCP bindings, then validate both discovery documents, the unauthenticated 401 challenge, and authenticated health/ESPN/MoneyPuck calls from ChatGPT. A public /health 200 or green CI alone does not establish MCP readiness. If 503 persists, inspect active version configuration and Worker logs before changing authorization. Legacy unauthenticated DevOps smoke may correctly get 401 once configured; do not reopen MCP. Do not rotate credentials, reset KV, or reharvest provider data for this configuration fix.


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

Candidate get_ufc_fighter_profile accepts {"league":"ufc","athleteId":"2504169"} (Diego Lopes: 4881999). It uses the smaller fixed ESPN Core athlete route, exact ID and full name, bounded fetch and a whitelisted projection of current age, DOB, provider display height/weight/reach, stance, division, association, missingFields, source and fetchedAt. No linked resources fetched or returned. Display weight is not official weigh-in; display units are preserved rather than guessing numeric units. No historical snapshot or independent forecast. Existing read-only owner OAuth policy unchanged. Candidate adds one tool (nine general ESPN tools and ten MoneyPuck tools when enabled); refresh installed discovery after deployment. Live CI checks verify both main-event fighter identities and height/reach display fields. Do not claim current profile is suitable for historical model training.



## Authenticated free GitHub access (candidate, #122 / #124)

The earlier owner-only gateway deliberately rejects every other GitHub account. This patch supports an owner-approved free tier without anonymous access or GitHub repository membership. Existing owner tokens retain the original owner grant; every new non-owner token is bound to its own verified positive GitHub numeric ID after the existing GitHub OAuth + PKCE flow. No GitHub token, login, private email or repository grant is stored. The canonical ChatGPT client, callback, audience and `sports:read` scope checks are unchanged.

- Free authenticated users get exactly nine basic read-only ESPN/research tools (health, scoreboard, schedule, game stats, injuries, standings, team stats, ESPN UFC profile and history).
- Owner-only market scanning, private MoneyPuck RPC, operator-imported UFCStats and browser extraction remain protected in both discovery and direct calls. Free health/initialize do not touch private UFCStats schema or storage.
- Separate Cloudflare rate limit bindings check each free identity and the service aggregate at 12 and 60 requests/minute per Cloudflare location, respectively. Counters are approximate/per-location, not a hard global provider quota. 429 includes Retry-After; limiter failure is 503, not unrestricted access.
- The existing master gate and secrets are unchanged. The non-secret, dashboard-managed `SPORTS_FREE_ACCESS=enabled` variable is **off by default** and deliberately absent from tracked vars; `keep_vars: true` retains an operator decision. Both limit bindings must be present. Turning the flag off immediately rejects even previously issued free grants at use; the owner can still connect. No new OAuth credentials or GitHub collaborator grants are required.

### Release and external-user acceptance

After green CI, R2 review and owner-approved deployment, verify rate-limit bindings and set `SPORTS_FREE_ACCESS=enabled` on the existing Sports Radar Worker only when the owner approves the basic public-research rollout. Confirm provider reuse/attribution and usage limits under #124; no private-data distribution or unrestricted premium claims. Verify the public OAuth challenge and metadata, then have a second user with their own GitHub account add the same HTTPS MCP endpoint using OAuth in an eligible ChatGPT account. Have them consent, list nine free tools, call health and an ESPN scoreboard, and verify owner-only calls are denied; independently retest the owner's existing connection. A mocked non-owner grant and green CI are not proof of real third-party ChatGPT authentication. Disconnect/reconnect a previously denied connection if needed. The installed personal plugin is PRIVATE; directory publication/eligibility is separate from server authorization and is not changed by this PR. For sharing with all eligible users, follow the ChatGPT plugin publication process rather than distributing owner credentials. No new plugin or DevOps access change.

Platform documentation: https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt and https://developers.openai.com/plugins/deploy/submission. Rate-limit API: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/.
