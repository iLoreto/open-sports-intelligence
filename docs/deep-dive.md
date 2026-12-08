# Premium Deep Dive — phased delivery

## UX
Keep free Analyze unchanged. Add an adjacent Deep Dive button in the scanner, including an accessible full-screen/responsive report with side-by-side comparisons, charts, collapsible source details, a live-data checkpoint and transparent missing-data states. Use existing app typography and responsive card sizing; match the chat report's visual hierarchy, not fixed device pixel sizes. On mobile stack cards; on desktop use two-column comparisons. The button and report UI are added in PR #102. The initial release is free; payment integration is deferred.

## API foundation
GET /api/games/deep-dive?league=champions&game=123
Same-origin Worker route, separate from /api/games/analyze. Uses existing ESPN public JSON data; no new paid sports-data API or LLM API required for deterministic statistics. Reports include last five and up to ten games, H2H up to ten, standings/injuries, recent home/away splits and chart-ready scoring/form/H2H aggregates. Historical coverage is partial and soccer may omit cross-competition results. Missing metrics are explicitly listed. No bookmaker price as a probability. No prediction until validated model exists.

Initial public release: Wrangler sets DEEP_DIVE_ACCESS=free; anonymous requests are permitted without a session or payment. In any other mode (including missing configuration), access fails closed without a trusted DEEP_DIVE_ENTITLEMENTS service binding. Contract POST https://entitlements.internal/check with user session cookie and feature sports-deep-dive, returning {allowed:true} only for validated eligible sessions. Not provisioned; no subscription/payment flow implemented. Do not bind a permissive mock in production. Review session handling and cookie scope before deployment.

## Report target — parity with chat
Shared: matchup header, league, Pacific start time, live status, last 5/10, H2H with venue, rank/standings, scoring and home/away charts, injury and lineup evidence, tactical/statistical strengths and weaknesses, dangerous underdog assessment when supported by data, sources/timestamps, confidence/coverage. Independent probability only after model validation and calibration. No invented metrics.

- Basketball: ESPN schedules, summary, standings, injuries; add team pace, efficiency, shooting/rebounding/turnovers, home/away and confirmed starters when data is available. Validate source definitions and date.
- Soccer: ESPN first; verify FotMob, official competition/team reports and permitted feeds. Add lineups, goals/xG, shots, big chances, possession, BTTS, home/away and competition/draw incentives. ESPN route support needs live tests and scanner currently lacks soccer rows. No protected scraping.
- Tennis: separate player/event adapter required; ESPN ATP/WTA coverage is not guaranteed for Challenger/ITF. Verify allowed official and specialist sources. Include ranking, surface win rate, last five/ten, head-to-head, serve/return, break points, fatigue and opponent quality. No team-sport schema reuse by pretending tennis players are teams.
- NHL: integrate private cached MoneyPuck snapshot service from PR #97 after approval, plus ESPN and confirmed goalie/line data. Do not trigger upstream MoneyPuck downloads.
- Other sports: tailored metrics rather than generic score comparisons.

## Acceptance / release gates
1. API tests, Worker typecheck, live representative event requests (no mock claims).
2. Provider coverage and access audit; document permitted access, freshness, quotas and missing fields. Do not purchase new API subscriptions without approval.
3. Finish sport adapters, live/lineup sources, reproducible models and chart schemas; validate historical samples and avoid lookahead.
4. Secure entitlement/session and payment integration, rate limits and private response caching policy.
5. Add Deep Dive beside Analyze and to supported soccer/tennis rows as those scanner adapters are added. Responsive chart UI and Playwright mobile/desktop tests. Verify free Analyze unchanged, no paid data leakage, no empty premium screens, cancellation and error/fallback behavior.
6. R2 review and owner approval before production deployment.

This PR is backend foundation only, not a finished premium report. No changes to production or UI.

## Final report section — Most Likely Winners
Every completed Deep Dive must conclude with a clearly labeled **Most Likely Winners** section. For an individual matchup show the statistically favored team/player, model-estimated win probability when validated, uncertainty, supporting evidence and main upset risks. Soccer models must include draw probability for regulation-time results and distinguish advancement from winning in regulation. If evidence or model validation is insufficient, explicitly report no reliable favorite rather than inventing a pick or probability. For a multi-match scan, rank supported forecasts by calibrated probability, show the top three when at least three qualified matchups exist, and identify dangerous underdogs separately. These are sports outcome forecasts, not betting recommendations: no odds, market prices, wagers, staking, payouts, or implied market probabilities. Display source freshness and model version. Probabilities must be independently derived from verified sports statistics and validated out of sample; no forced winner when uncertainty is excessive. The current API foundation does not yet implement this model or final report section; both are required before premium release.

## Research tab — free team comparison
The primary Run Deep Dive action opens the same report component used by the scanner. GET /api/teams/deep-dive?league=nba&left=2&right=10&sample=20 accepts the existing Research directory IDs and 5/10/20 completed-game samples, without a scheduled event. NBA app IDs are resolved through the existing abbreviation mapping to ESPN team profiles; other teams use ESPN IDs. The report includes last-five/ten summaries, selected-sample charts and venue splits, available injuries and historical H2H. No upcoming venue or lineup is assumed. Both routes use the same server-side free/paid mode. The original Basic comparison is retained, including the existing NHL xG panel; cached MoneyPuck integration into Deep Dive and the independent forecast model are still pending. Tennis player comparison and additional soccer league selection are not part of this UI change.
