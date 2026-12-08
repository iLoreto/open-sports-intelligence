# Sports Radar MCP — public read-only integration

The existing Cloudflare Worker now has a proposed `/mcp` route in this feature branch. After deployment, use:

https://open-sports-intelligence.iloreto97.workers.dev/mcp

This endpoint is intended for server-to-server MCP clients. It uses stateless JSON responses over Streamable HTTP, supporting the 2025-03-26, 2025-06-18 and 2025-11-25 protocol versions. No SSE GET stream or session persistence is required. The newer 2026 protocol and ChatGPT interoperability have not yet been tested. The implementation uses native Worker APIs rather than an SDK dependency; replace or extend it with the official SDK if conformance testing requires it.

## Tools

- get_scoreboard / get_schedule: league and date (YYYYMMDD)
- get_game_stats: league and ESPN eventId
- get_injuries / get_standings: league
- get_team_stats: league and ESPN teamId
- get_health: supported leagues and transport metadata (not a live provider probe)

Leagues: nba, wnba, nfl, nhl, mlb, atp, wta, epl, champions, seriea, laliga, ufc. ESPN endpoint support and schemas vary. ATP and WTA do not guarantee Challenger/ITF coverage. No fabricated scores, no market/order execution, no credentials, no arbitrary URL proxy. Errors are returned explicitly. Sources and retrieval timestamps are included with provider results. Raw upstream data is not normalized; the response is capped at 512 KiB upstream.

## Smoke test after preview deployment

```sh
MCP_URL=https://YOUR-PREVIEW.workers.dev/mcp
curl -fsS "$MCP_URL" -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}'
curl -fsS "$MCP_URL" -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' -H 'MCP-Protocol-Version: 2025-11-25' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
curl -fsS "$MCP_URL" -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' -H 'MCP-Protocol-Version: 2025-11-25' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_scoreboard","arguments":{"league":"atp","date":"20261208"}}}'
```

Update the date to the requested league-local schedule date for a current scoreboard. Inspect tool result isError and actual event coverage, not just HTTP status.

## Release gates

1. Run `npm run typecheck:worker` and `npm run test:scanner` from apps/web. Existing Worker integration tests include MCP tests.
2. Test the preview with an MCP client/Inspector; verify initialization, tools/list, tool calls, error handling and unsupported versions. Verify representative live endpoints for each advertised sport.
3. Add Cloudflare rate limits appropriate to upstream terms and traffic before enabling broad public access. Origin checks, timeouts and size bounds do not replace rate limiting. Browser cross-origin clients are not supported by this initial adapter.
4. Verify ESPN terms/data licensing, app privacy disclosures and publishing requirements. ESPN interfaces are unofficial and coverage is not guaranteed.
5. Obtain review and owner approval; merge and deploy through the established process.
6. Connect and verify the deployed MCP server in eligible ChatGPT developer mode or submit via the Apps SDK publishing process. A deployed MCP endpoint alone is not an installed or approved ChatGPT app.

References: https://modelcontextprotocol.io/specification/2025-11-25/basic/transports and https://developers.openai.com/apps-sdk/.
