import { assessMatchup } from './deep-dive-forecast.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import realWorker from './index.ts';
import { handleMcp as realMcp } from './mcp.ts';
import { observeRequest, REQUEST_ID_HEADER } from './diagnostics.ts';

const allow={limit:async()=>({success:true})};
const rateBindings={SPORTS_CLIENT_RATE_LIMIT:allow,SPORTS_SERVICE_RATE_LIMIT:allow,SPORTS_PROVIDER_RATE_LIMIT:allow,SPORTS_HEAVY_RATE_LIMIT:allow};
const worker={fetch:(req:Request,env:Parameters<typeof realWorker.fetch>[1],ctx?:unknown)=>realWorker.fetch(req,{...rateBindings,...env},ctx)};
const handleMcp=(req:Request,fetcher:typeof fetch=fetch,env:Parameters<typeof realMcp>[2]={},authorized=false)=>
  realMcp(req,fetcher,{...rateBindings,...env},authorized,authorized?'12345':undefined);

const scoreboardGame = (state: 'in' | 'pre' | 'post', hoursFromNow = 2) => ({
  date: new Date(Date.now() + hoursFromNow * 3600000).toISOString(),
  status: { type: { state, completed: state === 'post' } },
  competitions: [{ competitors: [
    { team: { displayName: 'Boston Celtics', name: 'Celtics' } },
    { team: { displayName: 'Philadelphia 76ers', name: '76ers' } }
  ] }]
});

const assets = { fetch: async () => new Response('asset') };
const request = (path: string, method = 'GET') => new Request('https://example.test' + path, { method });

test('NBA compare returns computed stats from completed team schedule events', async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async (input) => {
	const url = String(input);
	calls.push(url);
	assert.match(url, /site\.api\.espn\.com\/apis\/site\/v2\/sports\/basketball\/nba\/teams\/(bos|cle)\/schedule\?season=/);
	return Response.json({
	  events: [
		{
		  id: '1001',
		  date: '2026-11-01T20:00:00Z',
		  status: { type: { completed: true } },
		  competitions: [{ competitors: [
			{ homeAway: 'home', team: { abbreviation: 'BOS' }, score: '110' },
			{ homeAway: 'away', team: { abbreviation: 'CLE' }, score: '100' }
		  ] }]
		},
		{
		  id: '1002',
		  date: '2026-11-03T20:00:00Z',
		  status: { type: { completed: true } },
		  competitions: [{ competitors: [
			{ homeAway: 'home', team: { abbreviation: 'CLE' }, score: '105' },
			{ homeAway: 'away', team: { abbreviation: 'BOS' }, score: '99' }
		  ] }]
		},
		{
		  id: '1003',
		  date: '2026-11-05T20:00:00Z',
		  status: { type: { completed: false } },
		  competitions: [{ competitors: [
			{ homeAway: 'home', team: { abbreviation: 'BOS' }, score: '0' },
			{ homeAway: 'away', team: { abbreviation: 'CLE' }, score: '0' }
		  ] }]
		}
	  ]
	});
  };

  try {
	const response = await worker.fetch(request('/api/nba/compare?left=2&right=6&sample=5'), { ASSETS: assets });
	assert.equal(response.status, 200);
	const body = await response.json() as any;
	assert.equal(body.source, 'ESPN NBA scoreboard');
	assert.equal(body.left.games, 2);
	assert.equal(body.right.games, 2);
	assert.equal(body.left.wins, 1);
	assert.equal(body.right.wins, 1);
	assert.equal(body.left.recent.length, 2);
	assert.equal(body.partial, true);
	assert.equal(calls.length, 6);
  } finally {
	globalThis.fetch = originalFetch;
  }
});


const eventTicker = 'KXNBAGAME-BOSPHI';
const market = { ticker: eventTicker + '-BOS', title: 'Boston wins', status: 'active',
  yes_ask_dollars: '0.58', no_ask_dollars: '0.42' };
const scan = () => worker.fetch(request('/api/markets/scan?provider=kalshi&league=nba&min=50&max=72', 'POST'), { ASSETS: assets });
const discovery = (start: string) => ({
  events: [{ event_ticker: eventTicker, title: 'Boston at Philadelphia' }],
  milestones: [{ start_date: start, primary_event_tickers: [eventTicker] }],
  cursor: ''
});

test('scanner checks ESPN first and fetches quotes only for the exact matched event', async t => {
  const game = { ...scoreboardGame('in'), id: '123' };
  const calls: URL[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls.push(url);
    if (url.hostname === 'site.api.espn.com') return Response.json({ events: [game] });
    assert.equal(url.pathname, '/trade-api/v2/events');
    if (url.searchParams.has('series_ticker')) {
      assert.equal(url.searchParams.get('series_ticker'), 'KXNBAGAME');
      assert.equal(url.searchParams.get('with_milestones'), 'true');
      assert.equal(url.searchParams.has('with_nested_markets'), false);
      const sameTeamsTomorrow = 'KXNBAGAME-TOMORROW';
      const page = discovery(game.date);
      page.events.push({ event_ticker: sameTeamsTomorrow, title: 'Boston at Philadelphia' });
      page.milestones.push({ start_date: new Date(Date.parse(game.date) + 86400000).toISOString(), primary_event_tickers: [sameTeamsTomorrow] });
      return Response.json(page);
    }
    assert.equal(url.searchParams.get('tickers'), eventTicker);
    assert.equal(url.searchParams.get('with_nested_markets'), 'true');
    return Response.json({ events: [
      { event_ticker: eventTicker, title: 'Boston at Philadelphia', markets: [market] },
      { event_ticker: 'KXNBAGAME-UNREQUESTED', title: 'Boston at Philadelphia', markets: [{ ...market, ticker: 'UNREQUESTED' }] }
    ] });
  });
  const response = await scan();
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.scheduledGames, 1);
  assert.equal(body.sportsEvents, 1);
  assert.equal(body.markets[0]?.eventTicker, eventTicker);
  assert.equal(body.markets[0]?.espnGameId, '123');
  assert.equal(body.partialCoverage, false);
  assert.deepEqual(body.markets.map((m: any) => [m.ticker, m.side, m.askCents, m.gameStatus, m.gameStartAt]),
    [[market.ticker, 'YES', 58, 'live', game.date]]);
  assert.equal(calls.filter(url => url.hostname === 'site.api.espn.com').length, 3);
  assert.equal(calls.length, 5);
  assert.ok(calls.slice(0, 3).every(url => url.hostname === 'site.api.espn.com'));
});

test('scanner makes no Kalshi requests when ESPN lists only completed or later games', async t => {
  const games = [scoreboardGame('post', -2), scoreboardGame('pre', 24)];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    assert.equal(new URL(String(input)).hostname, 'site.api.espn.com');
    return Response.json({ events: games });
  });
  const response = await scan();
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.scheduledGames, 0);
  assert.deepEqual(body.markets, []);
  assert.equal(body.partialCoverage, false);
});

test('scanner marks a scheduled game as upcoming and reports a missing Kalshi event', async t => {
  const game = scoreboardGame('pre', 3);
  let omitEvent = false;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.hostname === 'site.api.espn.com') return Response.json({ events: [game] });
    if (url.searchParams.has('series_ticker')) return Response.json(discovery(game.date));
    return Response.json({ events: omitEvent ? [] : [{ event_ticker: eventTicker, title: 'Boston at Philadelphia', markets: [market] }] });
  });

  const response = await scan();
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.markets[0].gameStatus, 'upcoming');
  assert.equal(body.markets[0].gameStartAt, game.date);

  omitEvent = true;
  const incomplete = await scan();
  assert.equal(incomplete.status, 200);
  const partial = await incomplete.json() as any;
  assert.equal(partial.scheduledGames, 1);
  assert.equal(partial.partialCoverage, true);
  assert.deepEqual(partial.markets, []);
});

test('scanner stops bounded discovery without fetching quotes for an unresolved ESPN game', async t => {
  const game = scoreboardGame('pre');
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.hostname === 'site.api.espn.com') return Response.json({ events: [game] });
    assert.equal(url.searchParams.has('with_nested_markets'), false);
    return Response.json({ events: [], cursor: 'more-' + ++requests });
  });
  const response = await scan();
  assert.equal(response.status, 200);
  assert.equal((await response.json() as any).partialCoverage, true);
  assert.equal(requests, 4);
});

test('scanner retries a short Kalshi rate limit once', async t => {
  const game = scoreboardGame('in');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.hostname === 'site.api.espn.com') return Response.json({ events: [game] });
    assert.equal(url.searchParams.get('series_ticker'), 'KXNBAGAME');
    calls++;
    if (calls === 1) return new Response(null, { status: 429, headers: { 'Retry-After': '0' } });
    return Response.json({ events: [] });
  });
  const response = await scan();
  assert.equal(response.status, 200);
  assert.equal((await response.json() as any).rateLimited, false);
  assert.equal(calls, 2);
});

test('scanner surfaces sustained Kalshi throttling with Retry-After', async t => {
  const game = scoreboardGame('in');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    if (new URL(String(input)).hostname === 'site.api.espn.com') return Response.json({ events: [game] });
    calls++;
    return new Response(null, { status: 429, headers: { 'Retry-After': calls === 1 ? '0' : '30' } });
  });

  const response = await scan();
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('Retry-After'), '30');
  assert.deepEqual(await response.json(), {
    error: 'Kalshi is temporarily rate limiting scans. Please retry shortly.',
    rateLimited: true
  });
  assert.equal(calls, 2);
});

test('scanner preserves quotes if Kalshi throttles the second batch of exact event IDs', async t => {
  const start = scoreboardGame('in').date;
  const games = Array.from({ length: 21 }, (_, index) => {
    const suffix = String(index).padStart(2, '0');
    const ticker = 'KXNBAGAME-' + suffix;
    const teams = ['Away' + suffix, 'Home' + suffix];
    return { ticker, title: teams.join(' vs '), scoreboard: {
      id: suffix, date: start, status: { type: { state: 'in' } },
      competitions: [{ competitors: teams.map(displayName => ({ team: { displayName } })) }]
    } };
  });
  let quoteCalls = 0;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.hostname === 'site.api.espn.com') return Response.json({ events: games.map(g => g.scoreboard) });
    if (url.searchParams.has('series_ticker')) return Response.json({
      events: games.map(game => ({ event_ticker: game.ticker, title: game.title })),
      milestones: games.map(game => ({ start_date: start, primary_event_tickers: [game.ticker] }))
    });
    const batch = url.searchParams.get('tickers')?.split(',') ?? [];
    quoteCalls++;
    if (quoteCalls === 2) {
      assert.deepEqual(batch, [games[20].ticker]);
      return new Response(null, { status: 429, headers: { 'Retry-After': '30' } });
    }
    assert.equal(batch.length, 20);
    return Response.json({
      events: games.slice(0, 20).map(game => ({ event_ticker: game.ticker, title: game.title, markets: [
        { ...market, ticker: game.ticker + '-YES', title: 'Away wins' }
      ] }))
    });
  });
  const response = await scan();
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.rateLimited, true);
  assert.equal(body.partialCoverage, true);
  assert.equal(body.markets.length, 20);
  assert.equal(quoteCalls, 2);
});

test('scanner matches abbreviated Kalshi college team names to ESPN schools', async t => {
  const base = scoreboardGame('pre');
  const game = { ...base, competitions: [{ competitors: ['SE Louisiana Lions', 'Oregon State Beavers'].map(displayName => ({
    team: { displayName }
  })) }] };
  const ticker = 'KXNCAAMBGAME-SELAORST';
  const event = { event_ticker: ticker, title: 'Southeastern Louisiana vs Oregon St.' };
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.hostname === 'site.api.espn.com') {
      assert.equal(url.searchParams.get('groups'), '50');
      return Response.json({ events: [game] });
    }
    if (url.searchParams.has('series_ticker')) return Response.json({
      events: [event], milestones: [{ start_date: game.date, primary_event_tickers: [ticker] }]
    });
    assert.equal(url.searchParams.get('tickers'), ticker);
    return Response.json({ events: [{ ...event, markets: [
      { ...market, ticker: ticker + '-SELA', title: 'Southeastern Louisiana wins' }
    ] }] });
  });
  const response = await worker.fetch(request('/api/markets/scan?league=ncaam&min=50&max=72', 'POST'), { ASSETS: assets });
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.partialCoverage, false);
  assert.equal(body.markets.length, 1);
});

test('women’s college volleyball uses ESPN and the Kalshi match series', async t => {
  const fixture = scoreboardGame('pre');
  const game = { ...fixture, competitions: [{ competitors: ['Cincinnati Bearcats', 'Iowa State Cyclones'].map(displayName => ({
    team: { displayName }
  })) }] };
  const ticker = 'KXNCAAWVMATCH-CINISU';
  const event = { event_ticker: ticker, title: 'Cincinnati vs Iowa State' };
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.hostname === 'site.api.espn.com') {
      assert.match(url.pathname, /volleyball\/womens-college-volleyball\/scoreboard$/);
      return Response.json({ events: [game] });
    }
    if (url.searchParams.has('series_ticker')) {
      assert.equal(url.searchParams.get('series_ticker'), 'KXNCAAWVMATCH');
      return Response.json({ events: [event], milestones: [{ start_date: game.date, primary_event_tickers: [ticker] }] });
    }
    assert.equal(url.searchParams.get('tickers'), ticker);
    return Response.json({ events: [{ ...event, markets: [
      { ...market, ticker: ticker + '-ISU', title: 'Iowa State wins' }
    ] }] });
  });
  const response = await worker.fetch(request('/api/markets/scan?league=ncaav&min=50&max=72', 'POST'), { ASSETS: assets });
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.partialCoverage, false);
  assert.deepEqual(body.markets.map((item: { ticker: string }) => item.ticker), [ticker + '-ISU']);
});

test('volleyball research reads completed team schedules and reports sets', async t => {
  const game = { id: 'volley-1', date: new Date(Date.now() - 86400000).toISOString(),
    competitions: [{ status: { type: { completed: true } }, competitors: [
      { homeAway: 'home', team: { id: '221' }, score: { value: 3 } },
      { homeAway: 'away', team: { id: '97' }, score: { displayValue: '1' } }
    ] }] };
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    assert.match(new URL(String(input)).pathname, /volleyball\/womens-college-volleyball\/teams\/(221|97)\/schedule$/);
    return Response.json({ events: [game] });
  });
  const response = await worker.fetch(request('/api/leagues/ncaav/compare?left=221&right=97&sample=5'), { ASSETS: assets });
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.metricProfile.unit, 'sets');
  assert.equal(body.left.pointsFor, 3);
  assert.equal(body.right.pointsFor, 1);
  assert.equal(body.h2h.games, 1);
});

test('Analyze returns rankings, each team’s last five games, deduplicated head-to-head and known injuries', async t => {
  const l = { id: '2', displayName: 'Boston Celtics' };
  const r = { id: '20', displayName: 'Philadelphia 76ers' };
  const other = { id: '3', displayName: 'Opponent' };
  const fixtureNow = Date.now();
  const daysAgo = (days: number) => new Date(fixtureNow - days * 86400000).toISOString();
  const event = (id: string, days: number, first: typeof l, second: typeof r) => ({
    id, date: daysAgo(days), competitions: [{ status: { type: { completed: true } }, competitors: [
      { team: first, score: { value: 104 } }, { team: second, score: '100' }
    ] }]
  });
  const past = event('prior-game', 2, l, r);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls++;
    if (url.pathname.endsWith('/summary')) {
      assert.equal(url.searchParams.get('event'), '123');
      return Response.json({
        header: { season: { year: 2027 }, competitions: [{ date: daysAgo(-1), competitors: [{ team: l }, { team: r }] }] },
        injuries: [{ team: l, injuries: [
          { athlete: { displayName: 'Injured player' }, status: 'Out', details: { type: 'Knee' } },
          { athlete: { displayName: 'Available player' }, status: 'Active' }
        ] }]
      });
    }
    if (url.pathname.endsWith('/standings')) return Response.json({
      children: [{ name: 'Eastern Conference', standings: { entries: [{ team: l,
        stats: [{ name: 'playoffSeed', value: 3 }, { name: 'wins', displayValue: '11' }, { name: 'losses', displayValue: '6' }]
      }] } }]
    });
    assert.match(url.pathname, /\/teams\/(2|20)\/schedule$/);
    const left = url.pathname.includes('/2/');
    if (!left && url.searchParams.get('season') === '2026') return new Response(null, { status: 502 });
    return Response.json({ events: [
      past,
      ...Array.from({ length: 6 }, (_, index) => event(String((left ? 100 : 200) + index), index + 3, left ? l : r, other)),
      event('future-game', -1, l, r)
    ] });
  });

  const invalid = await worker.fetch(request('/api/games/analyze?league=__proto__&game=123'), { ASSETS: assets });
  assert.equal(invalid.status, 400);
  assert.equal(calls, 0);
  const response = await worker.fetch(request('/api/games/analyze?league=nba&game=123'), { ASSETS: assets });
  assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.deepEqual(body.teams[0].standing, { rank: 3, group: 'Eastern Conference', record: '11–6' });
  assert.deepEqual(body.teams.map((team: any) => team.recent.length), [5, 5]);
  assert.equal(body.teams[0].recent[0].opponent, r.displayName);
  assert.equal(body.teams[1].recent[0].result, 'L');
  assert.deepEqual(body.headToHead.map((meeting: any) => meeting.scores), [[104, 100]]);
  assert.deepEqual(body.teams[0].injuries.map((injury: any) => injury.player), ['Injured player']);
  assert.equal(body.teams[1].injuries, null);
  assert.equal(body.teams[1].historyPartial, true);
  const rpc = await mcpRequest('tools/call', {name:'analyze_matchup', arguments:{league:'nba',eventId:'123'}});
  const payload = (await rpc.json() as any).result;
  assert.equal(payload.isError,false);
  const {fetchedAt: mcpTime,...mcpBody} = JSON.parse(payload.content[0].text);
  const {fetchedAt: webTime,...webBody} = body;
  assert.ok(mcpTime && webTime);
  assert.deepEqual(mcpBody,webBody);
});


function mcpRequest(method: string, params: Record<string, unknown> = {}, options: { id?: number; origin?: string } = { id: 1 }) {
  const headers = new Headers({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' });
  if (options.origin) headers.set('Origin', options.origin);
  return handleMcp(new Request('https://example.test/mcp', { method: 'POST', headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: options.id, method, params }) }), fetch, {}, true);
}
test('MCP negotiates protocol, advertises accurate tool annotations and acknowledges notifications', async () => {
  const init = await mcpRequest('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.status, 200);
  assert.equal((await init.json() as any).result.protocolVersion, '2025-11-25');
  const listing = await mcpRequest('tools/list');
  const tools = (await listing.json() as any).result.tools;
  assert.ok(tools.some((t: any) => t.name === 'get_scoreboard'));
  assert.ok(tools.some((t: any) => t.name === 'get_ufcstats_fighter'));
  assert.deepEqual(tools.filter((t: any) => !t.annotations.readOnlyHint).map((t: any) => t.name), ['get_ufcstats_fighter']);
  assert.ok(tools.every((t: any) => t.annotations.destructiveHint === false));
  assert.equal((await mcpRequest('notifications/initialized', {}, {})).status, 202);
  assert.equal((await handleMcp(request('/mcp'),fetch,{},true)).status,405);
  assert.equal((await worker.fetch(request('/mcp'), { ASSETS: assets })).status,503);
});
test('MCP calls ESPN ATP and preserves provider data and provenance', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    assert.equal(String(input), 'https://site.api.espn.com/apis/site/v2/sports/tennis/atp/scoreboard?dates=20261208&limit=100');
    return Response.json({ events: [{ id: '123', status: { type: { state: 'in' } } }] });
  });
  const response = await mcpRequest('tools/call', { name: 'get_scoreboard', arguments: { league: 'atp', date: '20261208' } });
  const payload = (await response.json() as any).result;
  assert.equal(payload.isError, false);
  const data = JSON.parse(payload.content[0].text);
  assert.equal(data.data.events[0].id, '123');
  assert.ok(data.fetchedAt);
  assert.equal(mock.mock.callCount(), 1);
});
test('MCP refuses ESPN redirects using the configured Worker redirect mode', async t => {
  const upstream = t.mock.method(globalThis, 'fetch', async (_input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(init?.redirect, 'manual');
    return Response.redirect('https://example.test/elsewhere', 302);
  });
  const response = await mcpRequest('tools/call', { name: 'get_scoreboard', arguments: { league: 'champions', date: '20261209' } });
  const payload = (await response.json() as any).result;
  assert.equal(payload.isError, true);
  assert.equal(JSON.parse(payload.content[0].text).error, 'ESPN HTTP 302');
  assert.equal(upstream.mock.callCount(), 1);
});
test('MCP rejects invalid dates, inherited league names, arbitrary URLs and foreign origins without fetching', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Must not fetch'); });
  for (const args of [{ league: 'atp', date: '20260230' }, { league: 'constructor', date: '20261208' },
    { league: 'atp', date: '20261208', url: 'https://example.org' }]) {
    const response = await mcpRequest('tools/call', { name: 'get_scoreboard', arguments: args });
    assert.equal((await response.json() as any).result.isError, true);
  }
  assert.equal((await mcpRequest('tools/list', {}, { id: 1, origin: 'https://evil.example' })).status, 403);
  assert.equal(mock.mock.callCount(), 0);
});
test('MCP reports upstream failure instead of inventing scores', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('Unavailable', { status: 503 }));
  const response = await mcpRequest('tools/call', { name: 'get_scoreboard', arguments: { league: 'atp', date: '20261208' } });
  const payload = (await response.json() as any).result;
  assert.equal(payload.isError, true);
  assert.match(payload.content[0].text, /ESPN HTTP 503/);
});


test('premium deep-dive endpoint fails closed without verified entitlement', async t => {
  const upstream=t.mock.method(globalThis,'fetch',async()=>{throw Error('Unexpected upstream request');});
  const req=new Request('https://example.test/api/games/deep-dive?league=nba&game=123',{headers:{Cookie:'session=test'}});
  assert.equal((await worker.fetch(req,{ASSETS:assets})).status,503);
  assert.equal((await worker.fetch(req,{ASSETS:assets,DEEP_DIVE_ENTITLEMENTS:{fetch:async()=>Response.json({allowed:false})}})).status,403);
  assert.equal(upstream.mock.callCount(),0);
});
test('premium team deep dive uses ESPN schedules, charts, and ten-game samples', async t => {
  const logs:Record<string,unknown>[]=[];
  t.mock.method(console,'log',(entry:Record<string,unknown>)=>logs.push(entry));
  const fixtureNow=Date.now();
  const competitors=[{team:{id:'1',displayName:'Alpha'},homeAway:'home',score:'3'},{team:{id:'2',displayName:'Beta'},homeAway:'away',score:'1'}];
  const events=Array.from({length:12},(_,i)=>({id:String(1000+i),date:new Date(Date.now()-(i+1)*86400000).toISOString(),
    status:{type:{completed:true}},competitions:[{competitors}]}));
  const calls:string[]=[];
  t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{
    const url=String(input);calls.push(url);
    assert.match(url,/^https:\/\/site\.api\.espn\.com\//);
    if(url.includes('/summary?'))return Response.json({header:{season:{year:2026},competitions:[{date:new Date(fixtureNow+86400000).toISOString(),competitors}]},injuries:[]});
    if(url.includes('/schedule'))return Response.json({events});
    if(url.includes('/standings'))return Response.json({});
    throw Error('Unexpected endpoint');
  });
  const req=new Request('https://example.test/api/games/deep-dive?league=champions&game=123',{headers:{Cookie:'session=test'}});
  const response=await worker.fetch(req,{ASSETS:assets,DEEP_DIVE_ENTITLEMENTS:{fetch:async()=>Response.json({allowed:true})}});
  assert.equal(response.status,200);
  const data=await response.json() as any;
  assert.equal(data.requestedSample,10);assert.equal(data.teams[0].last5.wins,5);assert.equal(data.teams[0].last10.wins,10);
  assert.equal(data.teams[0].recentHome.sample,10);assert.equal(data.teams[1].recentAway.sample,10);
  assert.equal(data.assessment.favorite,'Alpha');assert.equal(data.assessment.probability,null);
  const model=logs.find(l=>l.event==='provider_result'&&l.requestId===response.headers.get(REQUEST_ID_HEADER));
  assert.equal(model?.modelVersion,data.assessment.version);
  assert.equal(model?.snapshotAt,data.fetchedAt);
  assert.equal(data.headToHead.bothScored,10);assert.equal(data.charts.length,3);assert.equal(data.coverage,'partial');
  assert.ok(data.missing.includes('independent probability model'));
  assert.ok(calls.some(url=>url.includes('/soccer/uefa.champions/')));
  const anonymous=new Request('https://example.test/api/games/deep-dive?league=champions&game=123');
  const free=await worker.fetch(anonymous,{ASSETS:assets,DEEP_DIVE_ACCESS:'free'});
  assert.equal(free.status,200);
  const web=await free.json() as any;
  assert.equal(web.teams[0].last10.sample,10);
  const rpc=new Request('https://example.test/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'deep_dive_matchup',arguments:{league:'champions',eventId:'123'}}})});
  const denied=await handleMcp(rpc.clone(),fetch,{DEEP_DIVE_ACCESS:'paid'},true);
  assert.ok((await denied.json() as any).error);
  const beforeMcp=logs.length;
  const allowed=await observeRequest(rpc,req=>handleMcp(req,fetch,{DEEP_DIVE_ACCESS:'free'},true));
  const payload=(await allowed.json() as any).result;
  assert.equal(payload.isError,false);
  const {fetchedAt:mt,...mr}=JSON.parse(payload.content[0].text);
  const {fetchedAt:wt,...wr}=web;
  assert.deepEqual(mr,wr);
  assert.match(web.reportFingerprint,/^[a-f0-9]{64}$/);
  const mcpModel=logs.slice(beforeMcp).find(l=>l.event==='provider_result'&&l.operation==='deep_dive'&&l.requestId===allowed.headers.get(REQUEST_ID_HEADER));
  assert.equal(mcpModel?.modelVersion,web.modelVersion);
  assert.equal(mcpModel?.snapshotAt,mt);
  assert.equal(mcpModel?.partial,true);
  assert.equal((await worker.fetch(anonymous,{ASSETS:assets,DEEP_DIVE_ACCESS:'paid'})).status,503);
});

test('diagnostics assign new edge IDs, normalize routes, redact secrets, and exclude assets',async t=>{
  const logs:Record<string,unknown>[]=[];
  t.mock.method(console,'log',(entry:Record<string,unknown>)=>logs.push(entry));
  const fake=crypto.randomUUID();
  const response=await worker.fetch(new Request('https://example.test/api/private-user-secret?token=query-secret',{
    headers:{[REQUEST_ID_HEADER]:fake,Authorization:'Bearer header-secret',Cookie:'session=cookie-secret'}
  }),{ASSETS:assets});
  const id=response.headers.get(REQUEST_ID_HEADER);assert.ok(id);assert.notEqual(id,fake);
  assert.equal(response.status,404);
  assert.equal(logs.length,1);assert.equal(logs[0].requestId,id);assert.equal(logs[0].route,'/api/unknown');
  assert.equal(logs[0].layer,'transport');assert.equal(logs[0].status,404);
  const next=await worker.fetch(request('/api/health'),{ASSETS:assets});
  assert.notEqual(next.headers.get(REQUEST_ID_HEADER),id);
  const asset=await worker.fetch(request('/index.html'),{ASSETS:assets});
  assert.equal(asset.headers.get(REQUEST_ID_HEADER),null);assert.equal(await asset.text(),'asset');
  assert.equal(logs.length,2);
  assert.doesNotMatch(JSON.stringify(logs),/private-user-secret|query-secret|header-secret|cookie-secret/);
  assert.ok(!JSON.stringify(logs).includes(fake));
});

test('observability preserves response bodies, redirects and cookies while safely reporting service faults',async t=>{
  const logs:Record<string,unknown>[]=[];
  t.mock.method(console,'log',(entry:Record<string,unknown>)=>logs.push(entry));
  const response=await observeRequest(new Request('https://example.test/authorize?state=private-state'),async req=>{
    assert.ok(req.headers.get(REQUEST_ID_HEADER));
    const headers=new Headers({Location:'https://github.com/login/oauth/authorize?state=private-state'});
    headers.append('Set-Cookie','first=private-cookie; Secure');headers.append('Set-Cookie','second=private-cookie; Secure');
    return new Response(null,{status:303,headers});
  });
  assert.equal(response.status,303);assert.equal(response.headers.get('Location'),'https://github.com/login/oauth/authorize?state=private-state');
  assert.equal(response.headers.getSetCookie().length,2);
  const error=await observeRequest(request('/api/health'),async()=>{throw Error('private-stack-and-key');});
  assert.equal(error.status,500);assert.equal((await error.json() as any).error,'Sports Radar temporarily unavailable');
  const fault=logs.find(l=>l.requestId===error.headers.get(REQUEST_ID_HEADER));
  assert.equal(fault?.code,'unhandled_exception');assert.equal(fault?.layer,'service');
  assert.doesNotMatch(JSON.stringify(logs),/private-state|private-cookie|private-stack-and-key|github.com/);
});

test('MCP request correlation distinguishes HTTP 200 RPC failure, provider failure and authenticated success',async t=>{
  const logs:Record<string,unknown>[]=[];
  t.mock.method(console,'log',(entry:Record<string,unknown>)=>logs.push(entry));
  const call=(name:string,providerStatus:number)=>observeRequest(new Request('https://example.test/mcp',{
    method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer secret-auth-token'},
    body:JSON.stringify({jsonrpc:'2.0',id:'private-rpc-id',method:'tools/call',params:{name,arguments:{league:'nba',date:'20261225'}}})
  }),req=>handleMcp(req,async()=>providerStatus===200?Response.json({events:[]}):new Response('private-provider-response',{status:providerStatus}),{},true));
  const invalid=await call('unknown-private-tool',200);assert.equal(invalid.status,200);
  assert.ok((await invalid.json() as any).error);
  const fail=await call('get_scoreboard',503);assert.equal(fail.status,200);
  assert.equal((await fail.json() as any).result.isError,true);
  const success=await call('get_scoreboard',200);assert.equal(success.status,200);
  assert.equal((await success.json() as any).result.isError,false);
  const events=(r:Response)=>logs.filter(l=>l.requestId===r.headers.get(REQUEST_ID_HEADER));
  assert.equal(events(invalid).find(l=>l.event==='mcp_rpc')?.rpcCode,-32602);
  assert.equal(events(fail).find(l=>l.event==='mcp_rpc')?.outcome,'tool_error');
  const provider=events(fail).find(l=>l.event==='provider_result');
  assert.equal(provider?.outcome,'provider_error');assert.equal(provider?.provider,'espn');
  assert.equal(provider?.errorCode,'http');assert.equal(provider?.httpStatus,503);
  assert.equal(events(success).find(l=>l.event==='provider_result')?.outcome,'ok');
  assert.equal(events(success).find(l=>l.event==='mcp_rpc')?.outcome,'ok');
  assert.ok(Number(events(success).find(l=>l.event==='mcp_rpc')?.toolPayloadBytes)>0);
  assert.doesNotMatch(JSON.stringify(logs),/private-rpc-id|secret-auth-token|unknown-private-tool|private-provider-response/);
});

test('OAuth failure stages correlate with the edge request without capturing state, codes or credentials',async t=>{
  const logs:Record<string,unknown>[]=[];
  t.mock.method(console,'log',(entry:Record<string,unknown>)=>logs.push(entry));
  t.mock.method(console,'warn',(entry:Record<string,unknown>)=>logs.push(entry));
  const {authHandler,ORIGIN}=await import('./sports-oauth-flow.mjs');
  const env={MONEYPUCK_GATEWAY_ACCESS:'enabled',SPORTS_GITHUB_CLIENT_ID:'private-client',SPORTS_GITHUB_CLIENT_SECRET:'private-secret',
    OAUTH_KV:{},MONEYPUCK_MCP:{},OAUTH_PROVIDER:{finishUpstream:async()=>{throw Error('private-state-error');}}};
  const response=await observeRequest(new Request(ORIGIN+'/callback?code=private-code&state=private-state'),req=>authHandler(req,env));
  assert.equal(response.status,400);
  const id=response.headers.get(REQUEST_ID_HEADER);
  assert.equal(logs.find(l=>l.event==='oauth_failure')?.requestId,id);
  assert.equal(logs.find(l=>l.event==='oauth_failure')?.stage,'finish_upstream');
  assert.equal(logs.find(l=>l.event==='request')?.requestId,id);
  assert.doesNotMatch(JSON.stringify(logs),/private-client|private-secret|private-code|private-state/);
});

test('market telemetry connects scan cache and snapshot to API and MCP request IDs',async t=>{
  const logs:Record<string,unknown>[]=[];
  t.mock.method(console,'log',(entry:Record<string,unknown>)=>logs.push(entry));
  t.mock.method(globalThis,'fetch',async()=>Response.json({events:[]}));
  const api=await scan();
  const apiBody=await api.json() as any;assert.equal(api.status,200);
  const mcp=await observeRequest(new Request('https://example.test/mcp',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'scan_markets',arguments:{provider:'kalshi',league:'nba',min:50,max:72}}})}),
    req=>handleMcp(req,fetch,{},true));
  assert.equal(mcp.status,200);assert.equal((await mcp.json() as any).result.isError,false);
  for(const response of [api,mcp]){
    const events=logs.filter(l=>l.requestId===response.headers.get(REQUEST_ID_HEADER));
    const provider=events.find(l=>l.event==='provider_result');
    assert.equal(provider?.operation,'market_scan');assert.equal(provider?.provider,'kalshi');
    assert.equal(provider?.outcome,'ok');assert.equal(provider?.cache,'unavailable');
    assert.equal(typeof provider?.snapshotAt,'string');assert.ok(events.some(l=>l.event==='request'));
  }
  assert.equal(logs.find(l=>l.requestId===api.headers.get(REQUEST_ID_HEADER)&&l.event==='provider_result')?.snapshotAt,apiBody.scannedAt);
});

test('free Research Deep Dive resolves NBA app IDs to real ESPN teams without an event',async t=>{
 const calls:string[]=[];
 const competitors=[{team:{id:'2',displayName:'Celtics'},homeAway:'home',score:'110'},{team:{id:'9',displayName:'Warriors'},homeAway:'away',score:'100'}];
 const events=Array.from({length:20},(_,i)=>({id:String(2000+i),date:new Date(Date.now()-(i+1)*86400000).toISOString(),status:{type:{completed:true}},competitions:[{competitors}]}));
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{
  const url=String(input);calls.push(url);
  if(url.endsWith('/teams/bos')||url.endsWith('/teams/2'))return Response.json({team:{id:'2',displayName:'Celtics'}});
  if(url.endsWith('/teams/gs')||url.endsWith('/teams/9'))return Response.json({team:{id:'9',displayName:'Warriors'}});
  if(/\/teams\/(2|9)\/schedule\?season=/.test(url))return Response.json({events});
  if(url.includes('/standings'))return Response.json({});
  if(url.includes('/injuries'))return Response.json({injuries:[]});
  throw Error('Unexpected provider URL: '+url);
 });
 const req=(sample:number,left='2',right='10')=>new Request('https://example.test/api/teams/deep-dive?league=nba&left='+left+'&right='+right+'&sample='+sample);
 const env={ASSETS:assets,DEEP_DIVE_ACCESS:'free'};
 const response=await worker.fetch(req(20),env);assert.equal(response.status,200);
 const report=await response.json() as any;
 assert.equal(report.eventId,null);assert.equal(report.eventDate,null);assert.equal(report.requestedSample,20);
 assert.equal(report.assessment.favorite,'Celtics');assert.equal(report.assessment.status,'lean');
 assert.equal(report.teams[1].id,'9');assert.equal(report.teams[0].selected.sample,20);assert.equal(report.teams[0].last10.sample,10);
 assert.equal(report.teams[0].last5.sample,5);assert.equal(report.teams[0].recentHome.sample,20);
 assert.equal(report.charts[1].series[0].values[0],20);assert.ok(!calls.some(u=>u.includes('/summary?')));
 const rpc=(args:Record<string,unknown>)=>new Request('https://example.test/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'deep_dive_teams',arguments:args}})});
 const args={league:'nba',leftTeamId:'2',rightTeamId:'9',sample:20};
 const reply=await handleMcp(rpc(args),fetch,{DEEP_DIVE_ACCESS:'free'},true);
 const payload=(await reply.json() as any).result;assert.equal(payload.isError,false);
 const {fetchedAt:mt,...mr}=JSON.parse(payload.content[0].text);
 const {fetchedAt:wt,...wr}=report;assert.deepEqual(mr,wr);
 const before=calls.length;
 assert.ok((await (await handleMcp(rpc(args),fetch,{DEEP_DIVE_ACCESS:'paid'},true)).json() as any).error);
 assert.equal((await handleMcp(rpc(args),fetch,{DEEP_DIVE_ACCESS:'free'},false)).status,401);
 for(const invalid of [{...args,sample:7},{...args,rightTeamId:'2'}])assert.equal((await (await handleMcp(rpc(invalid),fetch,{DEEP_DIVE_ACCESS:'free'},true)).json() as any).result.isError,true);
 assert.equal(calls.length,before);
 const short=await worker.fetch(req(5),env);assert.equal(short.status,200);
 const small=await short.json() as any;assert.equal(small.teams[0].recent.length,5);assert.equal(small.teams[0].last10.sample,10);
 assert.equal((await worker.fetch(req(7),env)).status,400);
 assert.equal((await worker.fetch(req(10,'2','2'),env)).status,400);
 assert.equal((await worker.fetch(req(10,'31','10'),env)).status,400);
 assert.equal((await worker.fetch(req(10),{ASSETS:assets,DEEP_DIVE_ACCESS:'paid'})).status,503);
});

test('Deep Dive accepts numeric IDs and rejects malformed IDs before upstream calls',async t=>{
 const upstream=t.mock.method(globalThis,'fetch',async()=>{throw Error('Unexpected upstream request');});
 const env={ASSETS:assets,DEEP_DIVE_ACCESS:'paid'};
 const check=(query:string)=>worker.fetch(new Request('https://example.test/api/games/deep-dive?league=nba&game='+encodeURIComponent(query)),env);
 for(const id of ['1','123','401812345','999999999999'])assert.equal((await check(id)).status,503);
 for(const id of ['','0','001','123abc','1\\ddd','1234567890123','../123','-1'])assert.equal((await check(id)).status,400);
 assert.equal(upstream.mock.callCount(),0);
});

test('historical favorite uses verified evidence and is symmetric when teams are swapped',()=>{
 const stats=(sample:number,wins:number,scored:number,allowed:number)=>({sample,wins,draws:0,losses:sample-wins,averageScored:scored,averageAllowed:allowed});
 const team=(id:string,name:string,wins:number,scored:number,allowed:number)=>({id,name,last10:stats(10,wins,scored,allowed),last5:stats(5,Math.round(wins/2),scored,allowed),recentHome:stats(5,3,scored,allowed),recentAway:stats(5,2,scored,allowed)});
 const a=team('1','Alpha',8,112,98),b=team('2','Beta',3,99,110);
 const opts={soccer:false,historyPartial:false,eventId:null};
 const h={sample:4,leftWins:3,rightWins:1,draws:0};
 const report=assessMatchup([a,b],h,opts);
 assert.equal(report.favorite,'Alpha');assert.equal(report.strength,'clear');assert.equal(report.probability,null);
 assert.equal(assessMatchup([b,a],{...h,leftWins:1,rightWins:3},opts).favorite,'Alpha');
 assert.equal(assessMatchup([a,{...a,id:'3',name:'Gamma'}],{sample:0,leftWins:0,rightWins:0,draws:0},opts).status,'even');
 assert.equal(assessMatchup([a,{...b,last5:stats(3,2,99,110)}],h,opts).status,'insufficient');
 assert.equal(assessMatchup([a,b],h,{...opts,historyPartial:true}).strength,'slight');
 assert.ok(assessMatchup([a,b],h,{...opts,soccer:true}).risks.some(r=>r.includes('draw is possible')));
 assert.ok(assessMatchup([a,b],{...h,leftWins:0,rightWins:4},opts).risks.some(r=>r.includes('Beta leads on head-to-head')));
});


// #178: the retired monitor has no active web scoreboard route. Preserve the
// shared provider/MCP contract assertions without claiming active web parity.
test('shared ESPN scoreboard service and MCP agree on frozen NBA and NHL events', async t => {
 const {readEspn}=await import('../../sports-mcp-core/espn-service.ts');
 const events=[{id:'101',status:{type:{state:'pre'}}},{id:'102',status:{type:{state:'in'}},competitions:[{competitors:[{team:{id:'1'},score:'3'}]}]},{id:'103',status:{type:{state:'post',completed:true}}}];
 const upstream=t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(String(input));assert.equal(url.origin,'https://site.api.espn.com');
  assert.match(url.pathname,/\/(basketball\/nba|hockey\/nhl)\/scoreboard$/);
  assert.equal(url.search,'?dates=20261209&limit=100');assert.equal(init?.redirect,'manual');
  return Response.json({events});
 });
 for(const league of ['nba','nhl']){
  const args={league,date:'20261209'};
  const direct=await readEspn('get_scoreboard',args,fetch);
  assert.equal(direct.ok,true);
  if(!direct.ok)throw Error('Fixture provider failed');
  for(const name of ['get_scoreboard','get_schedule']){
   const r=(await (await mcpRequest('tools/call',{name,arguments:args})).json() as any).result;
   assert.equal(r.isError,false);const value=JSON.parse(r.content[0].text);
   assert.deepEqual(value.data.events,direct.value.data.events);
   assert.equal(value.source,direct.value.source);assert.equal(value.coverage,direct.value.coverage);
   assert.ok(Number.isFinite(Date.parse(value.fetchedAt)));
  }
 }
 assert.equal(upstream.mock.callCount(),6);
});
test('shared scoreboard contract covers all twelve advertised MCP leagues',async t=>{
  const leagues={nba:'basketball/nba',wnba:'basketball/wnba',nfl:'football/nfl',nhl:'hockey/nhl',mlb:'baseball/mlb',atp:'tennis/atp',wta:'tennis/wta',epl:'soccer/eng.1',champions:'soccer/uefa.champions',seriea:'soccer/ita.1',laliga:'soccer/esp.1',ufc:'mma/ufc'};
  let expected='';
  const mock=t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{
    assert.equal(String(input),expected);return Response.json({events:[]});
  });
  for(const [league,path] of Object.entries(leagues)){
    expected='https://site.api.espn.com/apis/site/v2/sports/'+path+'/scoreboard?dates=20261209&limit=100';
    for(const name of ['get_scoreboard','get_schedule']){
      const response=await mcpRequest('tools/call',{name,arguments:{league,date:'20261209'}});
      const r=(await response.json() as any).result;
      assert.equal(r.isError,false);
      const value=JSON.parse(r.content[0].text);
      assert.deepEqual(value.data.events,[]);assert.equal(value.source,expected);
      assert.match(value.coverage,/Empty events do not prove no matches/);
    }
  }
  assert.equal(mock.mock.callCount(),24);
});
test('shared service and MCP preserve provider errors',async t=>{
 const {readEspn}=await import('../../sports-mcp-core/espn-service.ts');
 const mock=t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{
  if(String(input).includes('/hockey/nhl/'))return new Response('busy',{status:429});
  return Response.json({invalid:true});
 });
 for(const [league,error] of [['nhl','ESPN HTTP 429'],['nba','ESPN scoreboard schema missing events']]){
  const args={league,date:'20261209'};
  const direct=await readEspn('get_scoreboard',args,fetch);assert.equal(direct.ok,false);
  if(!direct.ok)assert.equal(direct.value.error,error);
  const r=(await (await mcpRequest('tools/call',{name:'get_scoreboard',arguments:args})).json() as any).result;
  assert.equal(r.isError,true);assert.equal(JSON.parse(r.content[0].text).error,error);
 }
 assert.equal(mock.mock.callCount(),4);
});
test('shared provider rejects invalid dates without fetch and keeps Nations alias private',async t=>{
 const {readEspn}=await import('../../sports-mcp-core/espn-service.ts');
 const mock=t.mock.method(globalThis,'fetch',async()=>{throw Error('Must not fetch')});
 for(const date of ['20260230','20261301','2026120x']){
  assert.equal((await readEspn('get_scoreboard',{league:'nba',date},fetch)).ok,false);
  const r=await mcpRequest('tools/call',{name:'get_scoreboard',arguments:{league:'nba',date}});
  assert.equal((await r.json() as any).result.isError,true);
 }
 const hidden=await mcpRequest('tools/call',{name:'get_scoreboard',arguments:{league:'nations',date:'20261209'}});
 assert.equal((await hidden.json() as any).result.isError,true);
 assert.equal(mock.mock.callCount(),0);
});
test('shared service and MCP reject oversized or invalid JSON',async t=>{
 const {readEspn}=await import('../../sports-mcp-core/espn-service.ts');
 let mode='oversize';
 t.mock.method(globalThis,'fetch',async()=>mode==='oversize'
  ?new Response(JSON.stringify({events:[],padding:'x'.repeat(512*1024)})):new Response('{broken'));
 for(const kind of ['oversize','invalid']){
  mode=kind;const args={league:'nba',date:'20261209'};
  const direct=await readEspn('get_scoreboard',args,fetch);assert.equal(direct.ok,false);
  const r=(await (await mcpRequest('tools/call',{name:'get_scoreboard',arguments:args})).json() as any).result;
  assert.equal(r.isError,true);
  if(!direct.ok){
   const detail=JSON.parse(r.content[0].text);
   assert.equal(detail.error,direct.value.error);
   assert.equal(detail.errorCode,kind==='oversize'?'oversize':'invalid_json');
   assert.equal(detail.errorCode,direct.value.errorCode);
  }
 }
});
test('removed monitor APIs use normal not-found handling without provider calls',async t=>{
 const upstream=t.mock.method(globalThis,'fetch',async()=>{throw Error('No upstream calls allowed')});
 const assets={fetch:async()=>{throw Error('No asset fallback allowed')}};
 for(const path of ['/api/live-monitor/scores?date=20261209','/api/live-monitor/trajectory?league=nba&event=401909296','/api/nba/momentum']){
  const response=await worker.fetch(new Request('https://sport.example'+path),{ASSETS:assets});
  assert.equal(response.status,404);
  assert.deepEqual(await response.json(),{error:'Not found'});
 }
 assert.equal(upstream.mock.callCount(),0);
});
// #116/#117 phase 2: actual dedicated handlers use the same bounded provider
// implementation, retaining their own projections and public-access guards.
test('general and dedicated team scoreboards agree on frozen non-market data',async t=>{
 const {service:basketball}=await import('../../basketball-mcp/index.ts');
 const {service:soccer}=await import('../../soccer-mcp/index.ts');
 const {clean}=await import('../../sports-mcp-core/transport.ts');
 const events=[{id:'101',status:{type:{state:'pre'}},odds:[{moneyline:50}]},{id:'102',status:{type:{state:'in'}},competitions:[{competitors:[{team:{id:'1'},score:'3'}],winprobability:[1]}]},{id:'103',status:{type:{state:'post',completed:true}}}];
 const requests:{url:string,redirect:RequestRedirect|undefined}[]=[];
 const upstream=t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
  requests.push({url:String(input),redirect:init?.redirect});
  assert.ok(init?.signal);assert.deepEqual(init?.headers,{Accept:'application/json'});
  return Response.json({events,season:{year:2026}});
 });
 for(const [league,dedicated] of [['nba',basketball],['epl',soccer]] as const){
  const args={league,date:'20261209'};
  const general=(await (await mcpRequest('tools/call',{name:'get_scoreboard',arguments:args})).json() as any).result;
  const response=await dedicated.handle(new Request('https://sport.example/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_scoreboard',arguments:args}})}),fetch);
  const result=(await response.json() as any).result;
  assert.equal(general.isError,false);assert.equal(result.isError,false);
  const raw=JSON.parse(general.content[0].text),projected=JSON.parse(result.content[0].text);
  assert.deepEqual(projected.data,clean(raw.data));assert.equal(projected.source,raw.source);
  assert.ok(Number.isFinite(Date.parse(projected.fetchedAt)));
  assert.notEqual(projected.data.events[0].odds,events[0].odds);
 }
 assert.equal(upstream.mock.callCount(),4);
 for(let i=0;i<requests.length;i+=2){assert.equal(requests[i].url,requests[i+1].url);assert.equal(requests[i].redirect,'manual');assert.equal(requests[i+1].redirect,'error');}
});
test('general and dedicated tennis use same scoreboard source with dedicated singles projection',async t=>{
 const {service:tennis}=await import('../../tennis-mcp/index.ts');
 const events=[{name:'Fixture tournament',surface:'Clay',groupings:[{grouping:{displayName:"Men's Singles"},competitions:[{id:'10',date:'2026-12-09T12:00:00Z',status:{type:{completed:true}},competitors:[{athlete:{id:'1',displayName:'Alpha'},winner:true,linescores:[{value:6}]},{athlete:{id:'2',displayName:'Beta'},winner:false,linescores:[{value:2}]}],statistics:{odds:[1],aces:3}}]}]}];
 const upstream=t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{
  assert.equal(String(input),'https://site.api.espn.com/apis/site/v2/sports/tennis/atp/scoreboard?dates=20261209&limit=100');
  return Response.json({events});
 });
 const general=(await (await mcpRequest('tools/call',{name:'get_scoreboard',arguments:{league:'atp',date:'20261209'}})).json() as any).result;
 const raw=JSON.parse(general.content[0].text);
 const response=await tennis.handle(new Request('https://sport.example/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_scoreboard',arguments:{tour:'atp',date:'20261209'}}})}),fetch);
 const result=(await response.json() as any).result;
 assert.equal(general.isError,false);assert.equal(result.isError,false);
 const projected=JSON.parse(result.content[0].text);
 assert.equal(projected.source,raw.source);assert.equal(projected.tournamentCount,1);assert.equal(projected.matchCount,1);
 assert.equal(projected.matches[0].id,raw.data.events[0].groupings[0].competitions[0].id);
 assert.deepEqual(projected.matches[0].statistics,{aces:3});
 assert.equal(upstream.mock.callCount(),2);
});
test('shared provider keeps gateway and dedicated payload boundaries and redirect modes',async()=>{
 const {fetchEspnJson}=await import('../../sports-mcp-core/espn-service.ts');
 const url='https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard';
 const fixture=(size:number)=>JSON.stringify({events:[],padding:'x'.repeat(size)});
 let mode:RequestRedirect|undefined;
 const source=(size:number):typeof fetch=>async(_input,init)=>{mode=init?.redirect;return new Response(fixture(size));};
 await assert.rejects(fetchEspnJson(url,source(512*1024),'gateway'),/Payload exceeds size limit/);
 assert.equal(mode,'manual');
 const allowed=await fetchEspnJson(url,source(512*1024),'dedicated');
 assert.deepEqual(allowed.events,[]);assert.equal(mode,'error');
 await assert.rejects(fetchEspnJson(url,source(1024*1024),'dedicated'),/Payload exceeds limit/);
});
test('shared provider rejects untrusted URLs before fetching for both adapter profiles',async()=>{
 const {fetchEspnJson}=await import('../../sports-mcp-core/espn-service.ts');
 let calls=0;const upstream:typeof fetch=async()=>{calls++;return Response.json({events:[]});};
 for(const profile of ['gateway','dedicated'] as const){
  for(const url of ['http://site.api.espn.com/x','https://site.api.espn.com.evil.example/x','https://site.api.espn.com:8443/x','https://user:pass@site.api.espn.com/x','https://evil.example/x']){
   await assert.rejects(fetchEspnJson(url,upstream,profile),/Provider not allowed/);
  }
 }
 assert.equal(calls,0);
});
test('shared provider preserves legacy errors and dedicated service disablement',async()=>{
 const {readEspn}=await import('../../sports-mcp-core/espn-service.ts');
 const {espn}=await import('../../sports-mcp-core/transport.ts');
 const {default:basketball}=await import('../../basketball-mcp/index.ts');
 const {default:soccer}=await import('../../soccer-mcp/index.ts');
 const {default:tennis}=await import('../../tennis-mcp/index.ts');
 const url='https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=20261209&limit=100';
 const args={league:'nba',date:'20261209'};
 for(const [make,gatewayError,dedicatedError] of [
  [()=>new Response('Unavailable',{status:503}),'ESPN HTTP 503','ESPN HTTP 503'],
  [()=>Response.json({errors:['fixture']}),'Unexpected ESPN response','Unexpected ESPN payload']
 ] as const){
  const upstream:typeof fetch=async()=>make();
  const response=await readEspn('get_scoreboard',args,upstream);
  assert.equal(response.ok,false);
  if(!response.ok)assert.equal(response.value.error,gatewayError);
  await assert.rejects(espn(url,upstream),error=>error instanceof Error&&error.message===dedicatedError);
 }
 for(const worker of [basketball,soccer,tennis]){
  assert.equal((await worker.fetch(new Request('https://sport.example/mcp',{method:'POST'}),{})).status,503);
 }
});


// #139: UFC card IDs and bout IDs are nested in the dated ESPN scoreboard.
test('UFC game stats resolves card and bout IDs through shared dated scoreboard', async t => {
  const {readEspn}=await import('../../sports-mcp-core/espn-service.ts');
  const bouts=[
    {id:'401936140',competitors:[{id:'5310567',athlete:{fullName:'Fixture Fighter A'},records:[{summary:'12-3-0'}]}],status:{type:{state:'pre',completed:false}}},
    {id:'401938971',competitors:[{id:'3115931',athlete:{fullName:'Fixture Fighter B'}}],status:{type:{state:'post',completed:true}}}
  ];
  const card={id:'600061401',name:'Fixture card',competitions:bouts};
  const upstream=t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{
    assert.equal(String(input),'https://site.api.espn.com/apis/site/v2/sports/mma/ufc/scoreboard?dates=20261212&limit=100');
    return Response.json({events:[card,{id:'600061402',competitions:[]}]});
  });
  const listing=(await (await mcpRequest('tools/list')).json() as any).result.tools;
  assert.equal(listing.find((tool:any)=>tool.name==='get_game_stats').inputSchema.properties.date.pattern,'^[0-9]{8}$');
  for(const [eventId,matchedIdType,competitions] of [[card.id,'card',bouts],[bouts[1].id,'bout',[bouts[1]]]] as const){
    const args={league:'ufc',eventId,date:'20261212'};
    const direct=await readEspn('get_game_stats',args,fetch);
    assert.equal(direct.ok,true);
    if(!direct.ok)throw Error('Fixture lookup failed');
    assert.deepEqual(direct.value.data,{matchedIdType,events:[{...card,competitions}]});
    assert.match(direct.value.coverage,/Not a detailed fight-statistics/);
    assert.ok(direct.value.fetchedAt);
    const rpc=(await (await mcpRequest('tools/call',{name:'get_game_stats',arguments:args})).json() as any).result;
    assert.equal(rpc.isError,false);
    const value=JSON.parse(rpc.content[0].text);
    assert.deepEqual(value.data,direct.value.data);
    assert.equal(value.source,direct.value.source);
    assert.equal(value.coverage,direct.value.coverage);
  }
  assert.equal(upstream.mock.callCount(),4);
});
test('UFC lookup rejects missing/invalid dates and IDs before fetching; other leagues retain summary route',async t=>{
  const {readEspn}=await import('../../sports-mcp-core/espn-service.ts');
  const upstream=t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{
    assert.equal(String(input),'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=123');
    return Response.json({boxscore:{}});
  });
  for(const args of [{league:'ufc',eventId:'123'},{league:'ufc',eventId:'123',date:'20260230'},{league:'ufc',eventId:'abc',date:'20261212'},{league:'nba',eventId:'123',date:'20261212'}]){
    const direct=await readEspn('get_game_stats',args,fetch);assert.equal(direct.ok,false);
    const rpc=(await (await mcpRequest('tools/call',{name:'get_game_stats',arguments:args})).json() as any).result;
    assert.equal(rpc.isError,true);
  }
  assert.equal(upstream.mock.callCount(),0);
  const result=await readEspn('get_game_stats',{league:'nba',eventId:'123'},fetch);
  assert.equal(result.ok,true);assert.equal(upstream.mock.callCount(),1);
});
test('UFC lookup fails explicitly for absent, ambiguous, malformed and failed upstream data',async()=>{
  const {readEspn}=await import('../../sports-mcp-core/espn-service.ts');
  const args={league:'ufc',eventId:'123',date:'20261212'};
  const cases:[()=>Response,RegExp][]=[
    [()=>Response.json({events:[]}),/not found.*coverage/],
    [()=>Response.json({events:[{id:'123',competitions:[{id:'123'}]}]}),/Ambiguous/],
    [()=>Response.json({events:[{id:'123',competitions:[{id:null}]}]}),/bout schema/],
    [()=>Response.json({events:[{id:'123'}]}),/card schema/],
    [()=>Response.json({}),/missing events/],
    [()=>new Response('Not available',{status:404}),/ESPN HTTP 404/]
  ];
  for(const [make,expected] of cases){
    const result=await readEspn('get_game_stats',args,async()=>make());
    assert.equal(result.ok,false);
    if(result.ok)throw Error('Unexpected lookup success');
    assert.match(result.value.error,expected);assert.ok(result.value.source);assert.ok(result.value.fetchedAt);
  }
});


test('UFC fighter history uses completed dated bouts, excludes future and deduplicates',async t=>{
  const {readEspn}=await import('../../sports-mcp-core/espn-service.ts');
  const fighter=(id:string,winner:boolean)=>({id,athlete:{fullName:'Fighter '+id},winner,records:[{type:'total',summary:'99-0-0'}]});
  const bout=(id:string,date:string,winner:boolean,completed=true)=>({id,date,competitors:[fighter('123',winner),fighter('456',!winner)],status:{type:{state:completed?'post':'pre',completed}},format:{regulation:{periods:3}}});
  const older=bout('10','2020-01-02T00:00:00Z',false);
  const recent=bout('11','2020-01-04T00:00:00Z',true);
  const future=bout('12','2020-01-06T00:00:00Z',true);
  const scheduled=bout('13','2020-01-03T00:00:00Z',false,false);
  const unknown={...bout('14','2020-01-03T00:00:00Z',false),competitors:[fighter('123',false),fighter('456',false)]};
  const mock=t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{
    const url=new URL(String(input));assert.equal(url.origin,'https://site.api.espn.com');assert.match(url.pathname,/\/mma\/ufc\/scoreboard$/);
    const day=url.searchParams.get('dates');
    if(day==='20200101')return Response.json({events:[{id:'111',competitions:[older]}]});
    if(day==='20200103')return Response.json({events:[{id:'111',competitions:[older]},{id:'222',competitions:[recent,unknown,scheduled,future]}]});
    return new Response('Unavailable',{status:503});
  });
  const args={league:'ufc',athleteId:'123',dates:['20200101','20200103','20200104'],cutoff:'20200105'};
  const direct=await readEspn('get_ufc_fighter_history',args,fetch);
  assert.equal(direct.ok,true);if(!direct.ok)throw Error('Unexpected failure');
  const data=direct.value.data as any;
  assert.equal(data.matchedCompletedBouts,3);assert.equal(data.excludedRows,2);
  assert.equal(data.recent5.sample,3);assert.equal(data.recent10.sample,3);
  assert.equal(data.recent5.wins,1);assert.equal(data.recent5.losses,1);assert.equal(data.recent5.unknown,1);
  assert.deepEqual(data.recent5.bouts.map((b:any)=>b.boutId),['11','14','10']);
  assert.equal(data.daysSinceLatestObservedFight,1);
  assert.equal(data.sources.filter((s:any)=>s.status==='error').length,1);
  assert.ok(!JSON.stringify(data).includes('99-0-0'));assert.match(direct.value.coverage,/Partial caller-selected/);
  const rpc=(await (await mcpRequest('tools/call',{name:'get_ufc_fighter_history',arguments:args})).json() as any).result;
  assert.equal(rpc.isError,false);
  const payload=JSON.parse(rpc.content[0].text);
  assert.deepEqual(payload.data.recent5,data.recent5);
  assert.equal(mock.mock.callCount(),6);
});

test('UFC fighter history validates bounds, exposes empty samples and rejects total provider failure',async()=>{
  const {readEspn}=await import('../../sports-mcp-core/espn-service.ts');
  const args={league:'ufc',athleteId:'123',dates:['20200101'],cutoff:'20200105'};
  let count=0;const upstream:typeof fetch=async()=>{count++;return Response.json({events:[]});};
  for(const changes of [{athleteId:'abc'},{league:'nba'},{dates:[]},{dates:['20200101','20200101']},{dates:['20200106']},{dates:['20200230']},{dates:Array.from({length:11},(_,i)=>'201912'+String(i+1).padStart(2,'0'))},{cutoff:'29990101'}]){
    assert.equal((await readEspn('get_ufc_fighter_history',{...args,...changes},upstream)).ok,false);
  }
  assert.equal(count,0);
  const empty=await readEspn('get_ufc_fighter_history',args,upstream);
  assert.equal(empty.ok,true);if(!empty.ok)throw Error('Unexpected failure');
  assert.equal(empty.value.data.matchedCompletedBouts,0);assert.equal(empty.value.data.daysSinceLatestObservedFight,null);
  const failed=await readEspn('get_ufc_fighter_history',args,async()=>new Response('Unavailable',{status:503}));
  assert.equal(failed.ok,false);
});

test('UFC fighter history excludes conflicting duplicate bout outcomes',async()=>{
  const {readEspn}=await import('../../sports-mcp-core/espn-service.ts');
  const args={league:'ufc',athleteId:'123',dates:['20200101','20200102'],cutoff:'20200105'};
  const upstream:typeof fetch=async input=>{
    const win=new URL(String(input)).searchParams.get('dates')==='20200101';
    return Response.json({events:[{id:'111',competitions:[{id:'10',date:'2020-01-02T00:00:00Z',status:{type:{state:'post',completed:true}},competitors:[{id:'123',athlete:{fullName:'Alpha'},winner:win},{id:'456',athlete:{fullName:'Beta'},winner:!win}]}]}]});
  };
  const result=await readEspn('get_ufc_fighter_history',args,upstream);
  assert.equal(result.ok,true);if(!result.ok)throw Error('Unexpected failure');
  assert.deepEqual(result.value.data.conflictingBoutIds,['10']);
  assert.equal(result.value.data.matchedCompletedBouts,0);
});


test('UFC profile preserves provider units and identity without exposing linked resources',async t=>{
  const {readEspn}=await import('../../sports-mcp-core/espn-service.ts');
  const mock=t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
    assert.equal(String(input),'https://sports.core.api.espn.com/v2/sports/mma/leagues/ufc/athletes/2504169');
    assert.equal(init?.redirect,'manual');
    return Response.json({id:'2504169',fullName:'Fixture Fighter',age:37,dateOfBirth:'1989-10-17T00:00:00Z',
      displayHeight:"5' 10\"",displayWeight:'155 lbs',displayReach:'74 in',stance:'Orthodox',
      weightClass:{text:'Lightweight'},association:{name:'Fixture gym'},
      statistics:{$ref:'http://example.invalid/never-follow'},records:{$ref:'http://example.invalid/records'}});
  });
  const args={league:'ufc',athleteId:'2504169'};
  const direct=await readEspn('get_ufc_fighter_profile',args,fetch);
  assert.equal(direct.ok,true);if(!direct.ok)throw Error('Fixture failed');
  assert.deepEqual(direct.value.data,{athleteId:'2504169',fullName:'Fixture Fighter',age:37,dateOfBirth:'1989-10-17',heightDisplay:"5' 10\"",weightDisplay:'155 lbs',reachDisplay:'74 in',stance:'Orthodox',weightClass:'Lightweight',association:'Fixture gym',missingFields:[]});
  assert.match(direct.value.coverage,/not an official weigh-in/);
  assert.ok(!JSON.stringify(direct.value.data).includes('$ref'));
  const rpc=(await (await mcpRequest('tools/call',{name:'get_ufc_fighter_profile',arguments:args})).json() as any).result;
  assert.equal(rpc.isError,false);
  assert.deepEqual(JSON.parse(rpc.content[0].text).data,direct.value.data);
  assert.equal(mock.mock.callCount(),2);
});
test('UFC profile fails identity mismatch and invalid arguments; missing metrics remain null',async()=>{
  const {readEspn}=await import('../../sports-mcp-core/espn-service.ts');
  const args={league:'ufc',athleteId:'123'};
  let calls=0;const fetcher:typeof fetch=async()=>{calls++;return Response.json({id:'123',fullName:'Fixture',age:-1,dateOfBirth:'2020-02-31',displayHeight:70,displayReach:'',stance:{unexpected:'data'}})};
  for(const change of [{athleteId:'../stats'},{league:'nba'},{athleteId:123}]){
    assert.equal((await readEspn('get_ufc_fighter_profile',{...args,...change},fetcher)).ok,false);
  }
  assert.equal(calls,0);
  const result=await readEspn('get_ufc_fighter_profile',args,fetcher);
  assert.equal(result.ok,true);if(!result.ok)throw Error('Fixture failed');
  for(const k of ['age','dateOfBirth','heightDisplay','weightDisplay','reachDisplay','stance','weightClass','association']){
    assert.equal(result.value.data[k],null);
    assert.ok((result.value.data.missingFields as string[]).includes(k));
  }
  for(const body of [{id:'124',fullName:'Other'},{id:'123'}]){
    const r=await readEspn('get_ufc_fighter_profile',args,async()=>Response.json(body));
    assert.equal(r.ok,false);
  }
  const failed=await readEspn('get_ufc_fighter_profile',args,async()=>new Response('unavailable',{status:403}));
  assert.equal(failed.ok,false);if(!failed.ok)assert.match(failed.value.error,/403/);
});


test('UFC automatic history follows exact UID index, Pacific dates and completed scoreboard IDs',async t=>{
  const {readEspn}=await import('../../sports-mcp-core/espn-service.ts');
  const uid=(card:string,bout:string)=>'s:3301~l:3321~e:'+card+'~c:'+bout;
  const a=uid('100','11'),b=uid('101','12'),future=uid('102','13'),wrong=uid('103','14'),bad=uid('104','15');
  const entry=(key:string,id:string,gameDate:string,opponentId='456')=>({uid:key,id,gameDate,opponent:{id:opponentId},gameResult:'W'});
  const index={athlete:{id:'123',fullName:'Fixture Fighter'},events:[a,b,a,future,wrong,bad,'other-league',null],
    eventsMap:{[a]:entry(a,'100','2020-01-02T02:00:00Z'),[b]:entry(b,'101','2020-01-03T22:00:00Z'),
      [future]:entry(future,'102','2020-01-05T00:00:00Z'),[wrong]:entry(wrong,'103','2020-01-04T22:00:00Z','999'),
      [bad]:entry(bad,'999','2020-01-01T00:00:00Z')}};
  const bout=(id:string,date:string,win:boolean)=>({id,date,competitors:[
    {id:'123',athlete:{fullName:'Fixture Fighter'},winner:win},
    {id:'456',athlete:{fullName:'Fixture Opponent'},winner:!win}],
    status:{type:{state:'post',completed:true}}});
  const mock=t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{
    const url=new URL(String(input));
    if(url.hostname==='site.web.api.espn.com'){
      assert.equal(url.pathname,'/apis/common/v3/sports/mma/ufc/athletes/123');return Response.json(index);
    }
    assert.equal(url.hostname,'site.api.espn.com');
    switch(url.searchParams.get('dates')){
      case '20200101':return Response.json({events:[{id:'100',competitions:[bout('11','2020-01-02T02:30:00Z',false)]}]});
      case '20200103':return Response.json({events:[{id:'101',competitions:[bout('12','2020-01-03T23:00:00Z',true),bout('99','2020-01-03T23:30:00Z',true)]}]});
      case '20200104':return Response.json({events:[{id:'103',competitions:[bout('14','2020-01-04T23:00:00Z',true)]}]});
      default:throw Error('Unexpected date '+url.searchParams.get('dates'));
    }
  });
  const args={league:'ufc',athleteId:'123',cutoff:'20200105'};
  const result=await readEspn('get_ufc_fighter_history',args,fetch);
  assert.equal(result.ok,true);if(!result.ok)throw Error('Automatic history failed');
  const data=result.value.data as any;
  assert.equal(data.historyMode,'automatic');
  assert.deepEqual(data.discovery.selectedDates,['20200104','20200103','20200101']);
  assert.equal(data.discovery.malformedRows,2);
  assert.equal(data.discovery.unsupportedRows,1);
  assert.equal(data.discovery.excludedRows,1);
  assert.deepEqual(data.discovery.unverifiedCandidates,[{cardId:'103',boutId:'14',day:'20200104'}]);
  assert.deepEqual(data.recent5.bouts.map((x:any)=>x.boutId),['12','11']);
  assert.equal(data.recent5.wins,1);assert.equal(data.recent5.losses,1);
  const listing=(await (await mcpRequest('tools/list')).json() as any).result.tools;
  assert.ok(!listing.find((x:any)=>x.name==='get_ufc_fighter_history').inputSchema.required.includes('dates'));
  const rpc=(await (await mcpRequest('tools/call',{name:'get_ufc_fighter_history',arguments:args})).json() as any).result;
  assert.equal(rpc.isError,false);
  assert.deepEqual(JSON.parse(rpc.content[0].text).data.recent5,data.recent5);
  assert.equal(mock.mock.callCount(),8);
});

test('UFC automatic history fails closed on invalid index or total upstream error and keeps manual mode',async()=>{
  const {readEspn}=await import('../../sports-mcp-core/espn-service.ts');
  const args={league:'ufc',athleteId:'123',cutoff:'20200105'};
  for(const body of [{athlete:{id:'999',fullName:'Other'},events:[],eventsMap:{}},
    {athlete:{id:'123',fullName:'Fixture'},events:['invalid'],eventsMap:{}},
    {athlete:{id:'123',fullName:'Fixture'},events:[],eventsMap:[]}]){
    let calls=0;
    const result=await readEspn('get_ufc_fighter_history',args,async()=>{calls++;return Response.json(body);});
    assert.equal(result.ok,false);assert.equal(calls,1);
  }
  const denied=await readEspn('get_ufc_fighter_history',args,async()=>new Response('Forbidden',{status:403}));
  assert.equal(denied.ok,false);if(!denied.ok)assert.match(denied.value.error,/403/);
  const manual=await readEspn('get_ufc_fighter_history',{...args,dates:['20200101']},async input=>{
    assert.equal(new URL(String(input)).hostname,'site.api.espn.com');return Response.json({events:[]});
  });
  assert.equal(manual.ok,true);
});

test('UFC automatic history caps scoreboard probes at ten distinct dates and exposes partial errors',async()=>{
  const {readEspn}=await import('../../sports-mcp-core/espn-service.ts');
  const entries=Array.from({length:12},(_,i)=>{
    const card=String(100+i),bout=String(200+i),uid='s:3301~l:3321~e:'+card+'~c:'+bout;
    return [uid,{id:card,uid,gameDate:'2020-01-'+String(i+1).padStart(2,'0')+'T22:00:00Z',opponent:{id:'456'}}] as const;
  });
  let calls=0;
  const result=await readEspn('get_ufc_fighter_history',{league:'ufc',athleteId:'123',cutoff:'20200201'},async input=>{
    const url=new URL(String(input));calls++;
    if(url.hostname==='site.web.api.espn.com')return Response.json({athlete:{id:'123',fullName:'Fixture'},events:entries.map(x=>x[0]),eventsMap:Object.fromEntries(entries)});
    if(url.searchParams.get('dates')==='20200112')return new Response('Forbidden',{status:403});
    return Response.json({events:[]});
  });
  assert.equal(result.ok,true);if(!result.ok)throw Error('Partial result expected');
  const data=result.value.data as any;
  assert.equal(calls,11);assert.equal(data.discovery.eligibleDates,12);assert.equal(data.discovery.selectedDates.length,10);
  assert.equal(data.sources.filter((x:any)=>x.status==='error').length,1);
  assert.equal(data.discovery.unverifiedCandidates.length,10);
  assert.equal(data.matchedCompletedBouts,0);
});


// UFCStats offline captures must never fall back to an ESPN athlete or a later snapshot.
test('UFCStats snapshot MCP uses exact provider ID, exclusive cutoff and owner-only reads',async()=>{
 const {readUfcStatsSnapshot}=await import('../../sports-mcp-core/ufcstats-service.ts');
 const id='a'.repeat(16), hash='b'.repeat(64), at='2026-01-01T00:00:00.000Z', cutoff='2026-01-02T00:00:00.000Z';
 const args={kind:'fighter',providerId:id,cutoff};
 const val=(unit:string,value:number|null)=>({display:value===null?'--':String(value),unit,value,missingReason:value===null?'not_reported':null});
 const p={type:'fighter',id,source:'https://ufcstats.com/fighter-details/'+id,capturedAt:at,importedAt:at,sha256:hash,
  normalizationVersion:'ufcstats-offline-v1',fullName:'Synthetic Fighter',recordDisplay:null,profileFields:{Reach:'--'},
  normalizedMetrics:{significantStrikesLandedPerMinute:val('per_minute',3.25),significantStrikesAbsorbedPerMinute:val('per_minute',0),
    significantStrikeAccuracy:val('percent',50),significantStrikeDefense:val('percent',null),
    takedownsPer15Minutes:val('per_15_minutes',1.25),takedownAccuracy:val('percent',40),takedownDefense:val('percent',60),submissionAttemptsPer15Minutes:val('per_15_minutes',0)}};
 let stored:any={captured_at:at,snapshot_sha256:hash,payload:JSON.stringify(p)},calls=0;
 const DB:any={prepare(sql:string){calls++;assert.match(sql,/WHERE kind = \? AND provider_id = \? AND captured_at < \? ORDER BY captured_at DESC LIMIT 1/);
  return {bind(...a:unknown[]){assert.deepEqual(a,['fighter',id,cutoff]);return {first:async()=>stored};}};}};
 const env={DB,UFCSTATS_SNAPSHOT_ACCESS:'enabled'};
 const req=(a:unknown=args)=>new Request('https://example.test/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_ufcstats_snapshot',arguments:a}})});
 const noFetch=async()=>{throw Error('No upstream fetch allowed');};
 const call=async(a:unknown=args,e:any=env)=>{const r=await handleMcp(req(a),noFetch,e,true);const j=await r.json() as any;return {error:j.error??j.result.isError,value:j.result?JSON.parse(j.result.content[0].text):null};};
 assert.equal((await handleMcp(req(),noFetch,env,false)).status,401);
 assert.equal((await call(args,{})).error,true);assert.equal(calls,0);
 assert.equal((await call({...args,providerId:'123'})).error,true);assert.equal(calls,0);
 assert.equal((await call({...args,cutoff:'2999-01-01T00:00:00.000Z'})).error,true);assert.equal(calls,0);
 assert.equal((await call({...args,url:'https://example.test'})).error,true); // invalid arguments, no storage read
 assert.equal(calls,0);
 const direct=await readUfcStatsSnapshot(args,env);
 const rpc=await call();
 assert.equal(direct.ok,true);assert.equal(rpc.error,false);assert.deepEqual(rpc.value.data,p);
 assert.equal(rpc.value.live,false);assert.deepEqual(rpc.value.data,(direct.value as any).data);
 assert.equal(rpc.value.data.normalizedMetrics.significantStrikeDefense.value,null);
 assert.equal(rpc.value.data.normalizedMetrics.significantStrikesAbsorbedPerMinute.value,0);
 stored={...stored,captured_at:cutoff};assert.equal((await call()).error,true);
 stored={captured_at:at,snapshot_sha256:hash,payload:JSON.stringify({...p,id:'c'.repeat(16)})};assert.equal((await call()).error,true);
 stored={captured_at:at,snapshot_sha256:hash,payload:JSON.stringify({...p,normalizedMetrics:{...p.normalizedMetrics,takedownDefense:val('percent',101)}})};assert.equal((await call()).error,true);
 stored={captured_at:at,snapshot_sha256:hash,payload:'x'.repeat(61441)};assert.equal((await call()).error,true);
 stored=null;assert.equal((await call()).value.error,'No UFCStats snapshot before cutoff');
});


test('UFCStats bound schema bootstrap is owner-only, idempotent, and leaves existing data alone',async()=>{
 const {DatabaseSync}=await import('node:sqlite');
 const {readFileSync}=await import('node:fs');
 const {UFCSTATS_SCHEMA_SQL}=await import('../../sports-mcp-core/ufcstats-service.ts');
 const migration=readFileSync(new URL('../migrations/0003_ufcstats_snapshots.sql',import.meta.url),'utf8');
 assert.equal(UFCSTATS_SCHEMA_SQL,migration.slice(migration.indexOf('CREATE TABLE')).trim());
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec('CREATE TABLE sentinel (id INTEGER PRIMARY KEY); INSERT INTO sentinel VALUES (1);');
 let reads=0,writes=0;
 const DB:any={prepare(sql:string){
   return {first:async()=>{reads++;return sqlite.prepare(sql).get()??null;},
     run:async()=>{writes++;return {meta:{changes:Number(sqlite.prepare(sql).run().changes)}};}};
 }};
 const env={DB};
 const req=(method:string,params:Record<string,unknown>)=>new Request('https://example.test/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
 const init=()=>req('initialize',{protocolVersion:'2025-11-25'});
 const health=async(e:any=env)=>{
   const r=await handleMcp(req('tools/call',{name:'get_health',arguments:{}}),fetch,e,true);
   return JSON.parse((await r.json() as any).result.content[0].text).ufcstats;
 };
 try{
   assert.equal((await handleMcp(init(),fetch,env,false)).status,401);
   assert.equal(reads,0);assert.equal(writes,0);
   assert.deepEqual(await health(),{schema:'missing',accessEnabled:false,live:false});
   assert.equal(writes,0);
   const invalid=await handleMcp(req('initialize',{}),fetch,env,true);
   assert.equal((await invalid.json() as any).error.code,-32602);assert.equal(writes,0);
   const result=await handleMcp(init(),fetch,env,true);
   assert.equal((await result.json() as any).result.protocolVersion,'2025-11-25');
   assert.equal(writes,1);
   assert.deepEqual(await health(),{schema:'ready',accessEnabled:false,live:false});
   await handleMcp(init(),fetch,env,true);assert.equal(writes,1);
   assert.equal(sqlite.prepare('SELECT id FROM sentinel').get()?.id,1);
   assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM ufcstats_snapshots').get()?.n,0);
   sqlite.exec('DROP TABLE ufcstats_snapshots; CREATE TABLE ufcstats_snapshots (unexpected TEXT);');
   await handleMcp(init(),fetch,env,true);assert.equal(writes,1);
   assert.equal((await health()).schema,'mismatch');
   const broken={DB:{prepare(){throw Error('D1 unavailable');}}};
   assert.equal((await handleMcp(init(),fetch,broken,true)).status,200);
   assert.equal((await health(broken)).schema,'unavailable');
 }finally{sqlite.close();}
});


test('UFCStats exact-name lookup fetches missing profile, stores it and serves cache without ESPN',async()=>{
 const {DatabaseSync}=await import('node:sqlite');
 const {UFCSTATS_SCHEMA_SQL}=await import('../../sports-mcp-core/ufcstats-service.ts');
 const {getUfcStatsFighter}=await import('../../sports-mcp-core/ufcstats-auto.ts');
 const sqlite=new DatabaseSync(':memory:');sqlite.exec(UFCSTATS_SCHEMA_SQL);
 const DB:any={prepare(sql:string){return {first:async()=>sqlite.prepare(sql).get()??null,bind(...args:any[]){return {first:async()=>sqlite.prepare(sql).get(...args)??null,run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}})};}};}};
 const id='a'.repeat(16),calls:string[]=[],waits:number[]=[];
 const make=(text:string,href?:string)=>({text,attributes:href?[{name:'href',value:href}]:[]});
 const env={DB,UFCSTATS_SNAPSHOT_ACCESS:'enabled',UFCSTATS_BROWSER:{async quickAction(action:string,opts:any){
  assert.equal(action,'scrape');const u=new URL(opts.url);assert.equal(u.hostname,'ufcstats.com');calls.push(u.pathname);
  const selectors=opts.elements.map((e:any)=>e.selector);
  const values=u.pathname.endsWith('/search')?[[make('Synthetic','/fighter-details/'+id)],[make('Fighter','/fighter-details/'+id)]]:[[make('Synthetic Fighter')],[make('Record: 10-1-0')],['Height: 5 ft','SLpM: 5.5','SApM: 2.1','Str. Acc.: 50%','Str. Def: 60%','TD Avg.: 1.2','TD Acc.: 30%','TD Def.: 80%','Sub. Avg.: 0'].map(x=>make(x))];
  return Response.json({success:true,result:selectors.map((selector:string,i:number)=>({selector,results:values[i]}))});
 }}};
 try{
 const a=await getUfcStatsFighter({fullName:'Synthetic Fighter'},env,async ms=>{waits.push(ms);});
 assert.equal(a.ok,true,JSON.stringify(a));assert.deepEqual(calls,['/statistics/fighters/search','/fighter-details/'+id]);assert.deepEqual(waits,[11000]);
 assert.equal((a.value as any).cache,'miss');assert.equal((a.value as any).data.normalizedMetrics.significantStrikeDefense.value,60);
 assert.equal(sqlite.prepare('SELECT count(*) AS n FROM ufcstats_snapshots').get()?.n,1);
 const b=await getUfcStatsFighter({fullName:'Synthetic Fighter'},env);assert.equal(b.ok,true);assert.equal((b.value as any).cache,'hit');assert.equal(calls.length,2);
 const req=new Request('https://example.test/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_ufcstats_fighter',arguments:{fullName:'Synthetic Fighter'}}})});
 assert.equal((await handleMcp(req.clone(),fetch,env,false)).status,401);
 const rpc=await handleMcp(req,async()=>{throw Error('ESPN must not be called');},env,true);
 assert.equal((await rpc.json() as any).result.isError,false);assert.equal(calls.length,2);
 const denied={...env,UFCSTATS_BROWSER:{quickAction:async()=>new Response('denied',{status:403})}};
 const failure=await getUfcStatsFighter({fullName:'Other Fighter'},denied,async()=>{throw Error('no retry');});
 assert.equal(failure.ok,false);assert.match((failure.value as any).error,/403/);
 assert.equal(sqlite.prepare('SELECT count(*) AS n FROM ufcstats_snapshots').get()?.n,1);
 }finally{sqlite.close();}
});

test('authenticated MCP market scan matches the web scanner on frozen provider fixtures', async t => {
  const game = { ...scoreboardGame('pre'), id: '123' };
  const mock = t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.hostname === 'site.api.espn.com') return Response.json({ events: [game] });
    if (url.searchParams.has('series_ticker')) return Response.json(discovery(game.date));
    assert.equal(url.searchParams.get('tickers'), eventTicker);
    return Response.json({ events: [{ event_ticker: eventTicker, title: 'Boston at Philadelphia', markets: [market] }] });
  });
  const web = await (await scan()).json() as any;
  const response = await mcpRequest('tools/call', { name: 'scan_markets', arguments: { provider: 'kalshi', league: 'nba', min: 50, max: 72 } });
  const payload = (await response.json() as any).result;
  assert.equal(payload.isError, false);
  const value = JSON.parse(payload.content[0].text);
  assert.equal(value.source, 'Kalshi public API');
  assert.equal(value.markets.length, 1);
  assert.ok(Number.isFinite(Date.parse(value.scannedAt)));
  assert.deepEqual({...value, scannedAt: null, cache: {...value.cache, ageSeconds: 0}},
    {...web, scannedAt: null, cache: {...web.cache, ageSeconds: 0}});
  assert.equal(mock.mock.callCount(), 10);
});

test('market scanner MCP rejects invalid arguments and unavailable Novig without fetching', async t => {
  const noFetch = t.mock.method(globalThis, 'fetch', async () => { throw Error('unexpected upstream call'); });
  const args = { provider: 'kalshi', league: 'nba', min: 50, max: 72 };
  const listing = await (await mcpRequest('tools/list')).json() as any;
  const definition = listing.result.tools.find((x: any) => x.name === 'scan_markets');
  assert.ok(definition.annotations.readOnlyHint);
  assert.deepEqual(definition._meta.securitySchemes, [{type:'oauth2',scopes:['sports:read']}]);
  const anonymous = new Request('https://example.test/mcp',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'scan_markets',arguments:args}})});
  assert.equal((await handleMcp(anonymous,fetch,{},false)).status,401);
  for (const invalid of [{...args,provider:'other'},{...args,league:'unknown-soccer'},{...args,min:72,max:50},{...args,min:'50'},{...args,min:0},{...args,url:'https://evil.invalid'}]) {
    const r = await mcpRequest('tools/call',{name:'scan_markets',arguments:invalid});
    assert.equal((await r.json() as any).result.isError,true);
  }
  const r = await mcpRequest('tools/call',{name:'scan_markets',arguments:{...args,provider:'novig',league:'nhl'}});
  const novig = (await r.json() as any).result;
  assert.equal(novig.isError,true);
  const web = await worker.fetch(request('/api/markets/scan?provider=novig&league=nhl&min=50&max=72','POST'),{ASSETS:assets});
  assert.equal(web.status,501);
  assert.deepEqual(JSON.parse(novig.content[0].text),await web.json());
  assert.equal(noFetch.mock.callCount(),0);
});

test('web and MCP market scan reuse the same D1 snapshot across different ranges', async t => {
  const {DatabaseSync} = await import('node:sqlite');
  const {readFileSync} = await import('node:fs');
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../migrations/0001_scan_cache.sql',import.meta.url),'utf8'));
  const DB = {prepare(sql:string) {
    const statement = sqlite.prepare(sql);
    return {bind(...args:any[]) {return {
      first: async <T>() => (statement.get(...args) ?? null) as T|null,
      run: async () => ({meta:{changes:Number(statement.run(...args).changes)}})
    }}, first: async <T>() => (statement.get() ?? null) as T|null,
    run: async () => ({meta:{changes:Number(statement.run().changes)}})};
  }};
  const game = {...scoreboardGame('pre'), id:'123'};
  const mock = t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL) => {
    const url = new URL(String(input));
    if (url.hostname === 'site.api.espn.com') return Response.json({events:[game]});
    if(url.searchParams.has('series_ticker'))return Response.json(discovery(game.date));
    return Response.json({events:[{event_ticker:eventTicker,title:'Boston at Philadelphia',markets:[market]}]});
  });
  try {
    const web = await (await worker.fetch(request('/api/markets/scan?provider=kalshi&league=nba&min=50&max=72','POST'),{ASSETS:assets,DB})).json() as any;
    assert.equal(web.cache.status,'miss');
    const r = new Request('https://example.test/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'scan_markets',arguments:{provider:'kalshi',league:'nba',min:40,max:45}}})});
    const rpc = (await (await handleMcp(r,fetch,{DB},true)).json() as any).result;
    assert.equal(rpc.isError,false);
    const value = JSON.parse(rpc.content[0].text);
    assert.equal(value.cache.status,'hit');
    assert.equal(value.scannedAt,web.scannedAt);
    assert.deepEqual(value.markets.map((m:any)=>[m.side,m.askCents]),[['NO',42]]);
    assert.equal(mock.mock.callCount(),5);
  } finally {sqlite.close();}
});

test('soccer regulation winner/draw scanner matches ESPN club aliases and excludes advancement',async t=>{
 const start=new Date(Date.now()+3600000).toISOString(),ticker='KXLALIGAGAME-FIXTURE';
 const game={id:'654',date:start,status:{type:{state:'pre',completed:false}},competitions:[{competitors:[
   {team:{id:'93',displayName:'Athletic Club',abbreviation:'ATH'}},
   {team:{id:'244',displayName:'Real Betis',abbreviation:'BET'}}
 ]}]};
 const rule='Resolves Yes after 90 minutes plus stoppage time (does not include extra time or penalties).';
 const offer=(suffix:string,label:string,overrides:Record<string,unknown>={})=>({ticker:ticker+'-'+suffix,title:label,yes_sub_title:label,status:'active',rules_primary:rule,yes_ask_dollars:'0.56',no_ask_dollars:'0.45',...overrides});
 const call=t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{
  const url=new URL(String(input));if(url.hostname==='site.api.espn.com'){assert.match(url.pathname,/soccer\/esp\.1\/scoreboard/);return Response.json({events:[game]});}
  if(url.searchParams.has('series_ticker')){
   assert.equal(url.searchParams.get('series_ticker'),'KXLALIGAGAME');
   return Response.json({events:[{event_ticker:ticker,title:'Bilbao vs Real Betis Seville'}],milestones:[{primary_event_tickers:[ticker],start_date:start}],cursor:''});
  }
  assert.equal(url.searchParams.get('tickers'),ticker);
  return Response.json({events:[{event_ticker:ticker,title:'Bilbao vs Real Betis Seville',markets:[
    offer('ATH','Bilbao'),offer('BET','Real Betis'),offer('TIE','Tie'),
    offer('ADV','Bilbao advances',{rules_primary:'Includes extra time and penalties.'}),
    offer('TOTAL','Over 2.5'),offer('MISSING','Real Betis',{rules_primary:''})
  ]}]});
 });
 const response=await worker.fetch(request('/api/markets/scan?provider=kalshi&league=laliga&min=1&max=99','POST'),{ASSETS:assets});
 assert.equal(response.status,200);
 const web=await response.json() as any;
 assert.equal(web.scheduledGames,1);
 assert.equal(web.partialCoverage,true);
 assert.equal(web.markets.length,6);
 assert.deepEqual(new Set(web.markets.map((m:any)=>m.title)),new Set(['Athletic Club wins · regulation time','Real Betis wins · regulation time','Draw · regulation time']));
 assert.ok(web.markets.every((m:any)=>m.espnGameId==='654'));
 const r=await mcpRequest('tools/call',{name:'scan_markets',arguments:{provider:'kalshi',league:'laliga',min:1,max:99}});
 const rpc=(await r.json() as any).result;assert.equal(rpc.isError,false);
 const data=JSON.parse(rpc.content[0].text);assert.deepEqual(data.markets,web.markets);assert.equal(call.mock.callCount(),10);
});


test('Novig NBA public catalog: exact ESPN identity, decimal asks and web/MCP parity', async t => {
  const startsTs = Date.now() + 3600000;
  const captured = {"marketId":"01a29188-29fe-7b11-ad2f-d91eec4cd04c","eventId":"01a29188-29bc-73d2-9915-811cb76ed6fa","marketType":"MONEY","status":"OPEN","voids":"FMV","description":"GSW","startsTs":1797996900000,"volume":49328,"openInterest":42166,"strike":"0","outcomes":[{"outcomeId":"01a29188-29fe-7b11-ad2f-d923d4d3ab20","name":"GSW","side":"HOME","status":"TBD","subjectId":"076aaf02-5466-4200-af25-b2448e916a14","last":"0.58","bid":{"price":"0.595","qty":150}},{"outcomeId":"01a29188-29fe-7b11-ad2f-d93d7476ff4d","name":"DAL","side":"AWAY","status":"TBD","subjectId":"59c5ec18-1f3a-4e8a-abe0-f197d0810121","last":"0.42","bid":{"price":"0.395","qty":10800}}]};
  const market = {...captured, startsTs};
  const event = {...{"eventId":"01a29188-29bc-73d2-9915-811cb76ed6fa","league":"NBA","sport":"BASKETBALL","status":"OPEN_PREGAME","startsTs":1797996900000,"description":"Dallas Mavericks @ Golden State Warriors","keys":["eventId","description","sport","league","status","startsTs","ids"],"competitors":[]}, startsTs};
  const game = {id:'401910171',date:new Date(startsTs-300000).toISOString(), status:{type:{state:'pre',completed:false}},
    competitions:[{competitors:[{homeAway:'home',team:{id:'9',displayName:'Golden State Warriors',abbreviation:'GS'}},
      {homeAway:'away',team:{id:'6',displayName:'Dallas Mavericks',abbreviation:'DAL'}}]}]};
  const mock = t.mock.method(globalThis,'fetch',async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === 'site.api.espn.com') return Response.json({events:[game]});
    assert.equal(url.origin,'https://api.novig.com');
    assert.equal(init?.method,'GET');
    assert.equal(init?.redirect,'error');
    if (url.pathname.endsWith('/catalog/markets')) {
      assert.equal(url.searchParams.get('league'),'NBA');
      assert.equal(url.searchParams.get('marketType'),'MONEY');
      return Response.json({items:[market]});
    }
    assert.equal(url.pathname,'/v3/public/catalog/events/'+market.eventId);
    return Response.json(event);
  });
  const params = 'provider=novig&league=nba&min=1&max=99';
  const webResponse = await worker.fetch(request('/api/markets/scan?'+params,'POST'),{ASSETS:assets});
  assert.equal(webResponse.status,200);
  const web = await webResponse.json() as any;
  assert.equal(web.partialCoverage,false);
  assert.deepEqual(web.markets.map((m:any)=>[m.side,m.askCents,m.novigQuote.ask,m.novigQuote.askQuantity]),[['AWAY',40.5,'0.405',150],['HOME',60.5,'0.605',10800]]);
  assert.equal(web.markets[1].espnGameId,'401910171');
  assert.equal(web.markets[1].novigQuote.last,'0.58');
  assert.equal(web.markets[1].yesAsk,null);
  assert.equal(web.markets[1].volume24h,null);
  assert.equal(web.markets[1].novigQuote.allTimeVolume,49328);
  const rpc = await mcpRequest('tools/call',{name:'scan_markets',arguments:{provider:'novig',league:'nba',min:1,max:99}});
  const result = (await rpc.json() as any).result;
  assert.equal(result.isError,false);
  const normalize = (x:any) => ({...x,scannedAt:null,cache:{...x.cache,ageSeconds:0},markets:x.markets.map((m:any)=>({...m,novigQuote:{...m.novigQuote,fetchedAt:null}}))});
  assert.deepEqual(normalize(JSON.parse(result.content[0].text)),normalize(web));
  assert.equal(mock.mock.callCount(),10);
});

test('Novig scanner fails closed for crossed, missing or ambiguous books and respects pagination and throttling', async () => {
  const {fetchNovigSnapshot} = await import('./novig-scan.ts');
  const now = Date.now(), startsTs = now + 3600000;
  const captured = {"marketId":"01a29188-29fe-7b11-ad2f-d91eec4cd04c","eventId":"01a29188-29bc-73d2-9915-811cb76ed6fa","marketType":"MONEY","status":"OPEN","voids":"FMV","description":"GSW","startsTs":1797996900000,"volume":49328,"openInterest":42166,"strike":"0","outcomes":[{"outcomeId":"01a29188-29fe-7b11-ad2f-d923d4d3ab20","name":"GSW","side":"HOME","status":"TBD","subjectId":"076aaf02-5466-4200-af25-b2448e916a14","last":"0.58","bid":{"price":"0.595","qty":150}},{"outcomeId":"01a29188-29fe-7b11-ad2f-d93d7476ff4d","name":"DAL","side":"AWAY","status":"TBD","subjectId":"59c5ec18-1f3a-4e8a-abe0-f197d0810121","last":"0.42","bid":{"price":"0.395","qty":10800}}]};
  const market = {...captured,startsTs};
  const event = {...{"eventId":"01a29188-29bc-73d2-9915-811cb76ed6fa","league":"NBA","sport":"BASKETBALL","status":"OPEN_PREGAME","startsTs":1797996900000,"description":"Dallas Mavericks @ Golden State Warriors","keys":["eventId","description","sport","league","status","startsTs","ids"],"competitors":[]},startsTs};
  const game = {id:'401910171',date:new Date(startsTs-300000).toISOString(),status:{type:{state:'pre',completed:false}},
    competitions:[{competitors:[{homeAway:'home',team:{id:'9',displayName:'Golden State Warriors',abbreviation:'GS'}},{homeAway:'away',team:{id:'6',displayName:'Dallas Mavericks',abbreviation:'DAL'}}]}]};
  const run = (fn:typeof fetch, games=[game]) => fetchNovigSnapshot(games,now,AbortSignal.timeout(10000),fn);
  const read = (items:any[], eventBody:any=event):typeof fetch => async input=>Response.json(String(input).includes('/markets?')?{items}:eventBody);
  const missing = structuredClone(market);
  delete (missing.outcomes[1] as any).bid;
  const m = await run(read([missing]));
  assert.equal(m.markets.length,1);
  assert.equal(m.markets[0].side,'AWAY');
  assert.equal(m.unavailableQuotes?.[0].reason,'No valid opposing bid');
  const crossed = structuredClone(market); crossed.outcomes[1].bid.price='0.500';
  assert.equal((await run(read([crossed]))).markets.length,0);
  assert.equal((await run(read([market,market]))).markets.length,0);
  assert.equal((await run(read([market],{...event,league:'NHL'}))).markets.length,0);
  assert.equal((await run(read([market],{...event,status:'OPEN_INGAME'}))).markets.length,0);
  assert.equal((await run(read([market]),[game,{...game,id:'401910172'}])).markets.length,0);
  assert.equal((await run(async()=>{throw Error('no upstream calls')},[])).markets.length,0);
  let calls=0;
  const rate=await run(async()=>{calls++;return new Response(null,{status:429,headers:{'Retry-After':'90'}})});
  assert.equal(calls,1); assert.equal(rate.retryAfterSeconds,90); assert.equal(rate.markets.length,0);
  await assert.rejects(run(async()=>new Response(null,{status:403})),/403/);
  calls=0;
  await assert.rejects(run(async input=>{calls++;if(calls===2)assert.equal(new URL(String(input)).searchParams.get('after'),'opaque');return Response.json({items:[],next:'opaque'})}),/repeated/);
  assert.equal(calls,2);
  calls=0;
  const bounded=await run(async()=>Response.json({items:[],next:'page'+(++calls)}));
  assert.equal(calls,4); assert.equal(bounded.partialCoverage,true);
  await assert.rejects(run(async()=>Response.json({unexpected:[]})),/Unexpected Novig catalog/);
});

test('Novig D1 cache isolates leagues and Kalshi, and shares provider rate-limit cooldown across ranges', async () => {
  const {sharedScan, NOVIG_SCAN_KEY, NOVIG_COOLDOWN_KEY, SCAN_KEY} = await import('./scan-cache.ts');
  const {DatabaseSync} = await import('node:sqlite');
  const {readFileSync} = await import('node:fs');
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../migrations/0001_scan_cache.sql',import.meta.url),'utf8'));
  const DB = {prepare(sql:string) { const stmt=sqlite.prepare(sql); return {bind(...args:any[]) {return {
    first:async <T>()=>(stmt.get(...args)??null) as T|null,run:async()=>({meta:{changes:Number(stmt.run(...args).changes)}})
  }}, first:async <T>()=>(stmt.get()??null) as T|null, run:async()=>({meta:{changes:Number(stmt.run().changes)}})} }};
  let now=Date.now(), calls=0;
  const base={source:'fixture',provider:'novig',scannedAt:new Date(now).toISOString(),sportsEvents:0,pagesScanned:1,nestedMarkets:0,quotedMarkets:0,fetchedMarkets:0,partialCoverage:true,note:'rate limited',markets:[],rateLimited:true,retryAfterSeconds:90};
  try {
    await sharedScan(DB,1,99,async()=>({...base,provider:'kalshi',rateLimited:false,retryAfterSeconds:undefined}),{scope:'nba',now:()=>now});
    const nfl=await sharedScan(DB,1,99,async()=>({...base,rateLimited:false,retryAfterSeconds:undefined,note:'NFL independently cached'}),{scope:'nfl',provider:'novig',now:()=>now});
    assert.equal(nfl.cache.status,'miss');
    const first=await sharedScan(DB,1,99,async()=>{calls++;return base},{scope:'nba',provider:'novig',now:()=>now});
    assert.equal(first.cache.status,'miss'); assert.equal(first.cache.ttlSeconds,90);
    now+=61000;
    const second=await sharedScan(DB,50,72,async()=>{throw Error('cooldown must prevent requests')},{scope:'nba',provider:'novig',now:()=>now});
    assert.equal(second.cache.status,'hit'); assert.equal(second.cache.ageSeconds,61); assert.equal(calls,1);
    const crossLeague=await sharedScan(DB,1,99,async()=>{throw Error('provider cooldown must prevent NFL requests')},{scope:'nfl',provider:'novig',now:()=>now});
    assert.equal(crossLeague.rateLimited,true);assert.equal(crossLeague.markets.length,0);
    assert.deepEqual(sqlite.prepare('SELECT cache_key FROM scan_cache ORDER BY cache_key').all().map(x=>x.cache_key),[SCAN_KEY+':nba',NOVIG_COOLDOWN_KEY,NOVIG_SCAN_KEY+':nba',NOVIG_SCAN_KEY+':nfl']);
  } finally {sqlite.close()}
});

test('Novig NFL uses captured full-game MONEY shape, exact ESPN sides, tie settlement and web/MCP parity', async t => {
  const startsTs = Date.now()+3600000;
  const market = {...{"marketId":"01a27f7c-d530-7c51-b496-b65a24c20404","eventId":"01a27f7c-d473-7a20-8def-f242ab10a69a","marketType":"MONEY","status":"OPEN","startsTs":1798506900000,"voids":"FMV","strike":"0","description":"DET","outcomes":[{"outcomeId":"01a27f7c-d530-7c51-b496-b661e12ef54d","name":"DET","side":"HOME","status":"TBD","subjectId":"6a8b85f2-5a77-4176-908e-a58095dc5a80","last":"0.72","bid":{"price":"0.715","qty":110030}},{"outcomeId":"01a27f7c-d530-7c51-b496-b67eb9bf861f","name":"NYG","side":"AWAY","status":"TBD","subjectId":"c8b340dd-4d70-4334-8e82-aa470f1f7b21","last":"0.28","bid":{"price":"0.28","qty":1453326}}]},startsTs};
  const event = {...{"eventId":"01a27f7c-d473-7a20-8def-f242ab10a69a","league":"NFL","sport":"FOOTBALL","status":"OPEN_PREGAME","startsTs":1798506900000,"description":"New York Giants @ Detroit Lions"},startsTs};
  const game = {id:'401873155',date:new Date(startsTs).toISOString(),status:{type:{state:'pre',completed:false}},competitions:[{competitors:[{"homeAway":"home","team":{"id":"8","displayName":"Detroit Lions","abbreviation":"DET"}},{"homeAway":"away","team":{"id":"19","displayName":"New York Giants","abbreviation":"NYG"}}]}]};
  const calls=t.mock.method(globalThis,'fetch',async (input:RequestInfo|URL,init?:RequestInit)=>{
    const url=new URL(String(input));
    if(url.hostname==='site.api.espn.com'){assert.match(url.pathname,/football\/nfl\/scoreboard/);return Response.json({events:[game]});}
    assert.equal(url.hostname,'api.novig.com');assert.equal(init?.method,'GET');
    if(url.pathname.endsWith('/markets')){
      assert.equal(url.searchParams.get('league'),'NFL');assert.equal(url.searchParams.get('marketType'),'MONEY');
      return Response.json({items:[market]});
    }
    assert.equal(url.pathname,'/v3/public/catalog/events/'+market.eventId);
    return Response.json(event);
  });
  const web=await worker.fetch(request('/api/markets/scan?provider=novig&league=nfl&min=1&max=99','POST'),{ASSETS:assets});
  assert.equal(web.status,200);
  const data=await web.json() as any;
  assert.equal(data.partialCoverage,false);
  assert.deepEqual(data.markets.map((x:any)=>[x.side,x.askCents,x.novigQuote.ask]),[['AWAY',28.5,'0.285'],['HOME',72,'0.720']]);
  assert.ok(data.markets.every((x:any)=>x.espnGameId==='401873155'&&x.novigQuote.league==='NFL'&&x.novigQuote.marketType==='MONEY'&&x.novigQuote.voids==='FMV'&&x.novigQuote.settlement.includes('final tie pays 0.500')));
  const rpc=await mcpRequest('tools/call',{name:'scan_markets',arguments:{provider:'novig',league:'nfl',min:1,max:99}});
  const result=(await rpc.json() as any).result;
  assert.equal(result.isError,false);
  const normalize=(x:any)=>({...x,scannedAt:null,cache:{...x.cache,ageSeconds:0},markets:x.markets.map((m:any)=>({...m,novigQuote:{...m.novigQuote,fetchedAt:null}}))});
  assert.deepEqual(normalize(JSON.parse(result.content[0].text)),normalize(data));
  assert.equal(calls.mock.callCount(),10);
});

test('NFL rejects PUSH/segment/other-sport markets, completed games and cross-league aliases', async () => {
  const {fetchNovigSnapshot}=await import('./novig-scan.ts');
  const now=Date.now(),startsTs=now+3600000;
  const market={...{"marketId":"01a27f7c-d530-7c51-b496-b65a24c20404","eventId":"01a27f7c-d473-7a20-8def-f242ab10a69a","marketType":"MONEY","status":"OPEN","startsTs":1798506900000,"voids":"FMV","strike":"0","description":"DET","outcomes":[{"outcomeId":"01a27f7c-d530-7c51-b496-b661e12ef54d","name":"DET","side":"HOME","status":"TBD","subjectId":"6a8b85f2-5a77-4176-908e-a58095dc5a80","last":"0.72","bid":{"price":"0.715","qty":110030}},{"outcomeId":"01a27f7c-d530-7c51-b496-b67eb9bf861f","name":"NYG","side":"AWAY","status":"TBD","subjectId":"c8b340dd-4d70-4334-8e82-aa470f1f7b21","last":"0.28","bid":{"price":"0.28","qty":1453326}}]},startsTs};
  const event={...{"eventId":"01a27f7c-d473-7a20-8def-f242ab10a69a","league":"NFL","sport":"FOOTBALL","status":"OPEN_PREGAME","startsTs":1798506900000,"description":"New York Giants @ Detroit Lions"},startsTs};
  const game={id:'401873155',date:new Date(startsTs).toISOString(),status:{type:{state:'pre',completed:false}},competitions:[{competitors:[{"homeAway":"home","team":{"id":"8","displayName":"Detroit Lions","abbreviation":"DET"}},{"homeAway":"away","team":{"id":"19","displayName":"New York Giants","abbreviation":"NYG"}}]}]};
  const run=(m:any,e:any,g=game)=>fetchNovigSnapshot([g],now,AbortSignal.timeout(5000),async input=>Response.json(String(input).includes('/markets?')?{items:[m]}:e),'nfl');
  assert.equal((await run({...market,voids:'PUSH'},event)).markets.length,0);
  assert.equal((await run({...market,marketType:'MONEY_1H'},event)).markets.length,0);
  assert.equal((await run(market,{...event,sport:'BASKETBALL'})).markets.length,0);
  assert.equal((await run(market,{...event,league:'NBA'})).markets.length,0);
  assert.equal((await run(market,event,{...game,status:{type:{state:'post',completed:true}}})).markets.length,0);
  const wrong=structuredClone(market);wrong.outcomes[0].name='GSW';
  const wrongGame=structuredClone(game);wrongGame.competitions[0].competitors[0].team.id='9';
  assert.equal((await run(wrong,event,wrongGame)).markets.length,0);
});

test('portal admission limits share provider/action/service keys and never expose the client network',async t=>{
  const calls:{scope:string;key:string}[]=[],logs:unknown[]=[];
  t.mock.method(console,'log',(entry:unknown)=>logs.push(entry));
  const limiter=(scope:string,success:boolean)=>({limit:async({key}:{key:string})=>{calls.push({scope,key});return {success};}});
  const noFetch=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected upstream');});
  const env={ASSETS:assets,SPORTS_CLIENT_RATE_LIMIT:limiter('client',true),SPORTS_PROVIDER_RATE_LIMIT:limiter('provider',true),
    SPORTS_HEAVY_RATE_LIMIT:limiter('heavy',true),SPORTS_SERVICE_RATE_LIMIT:limiter('service',false)};
  const scan=async(ip:string,forwarded:string)=>realWorker.fetch(new Request('https://example.test/api/markets/scan?provider=novig&league=nba&min=1&max=99',{
    method:'POST',headers:{'CF-Connecting-IP':ip,'X-Forwarded-For':forwarded}}),env);
  const first=await scan('192.0.2.10','198.51.100.20');
  assert.equal(first.status,429);assert.equal(first.headers.get('Retry-After'),'60');
  assert.equal(first.headers.get('Cache-Control'),'no-store');
  assert.deepEqual(await first.json(),{error:'Sports Radar is temporarily busy. Retry in 60 seconds.',code:'RATE_LIMITED',retryAfterSeconds:60});
  assert.deepEqual(calls.map(c=>c.scope),['client','provider','heavy','service']);
  assert.match(calls[0].key,/^[a-f0-9]{64}$/);
  assert.deepEqual(calls.slice(1).map(c=>c.key),['novig','novig','sports-radar']);
  const key=calls[0].key;
  await scan('192.0.2.10','198.51.100.21');assert.equal(calls[4].key,key);
  await scan('192.0.2.11','198.51.100.20');assert.notEqual(calls[8].key,key);
  assert.equal(noFetch.mock.callCount(),0);
  assert.doesNotMatch(JSON.stringify(logs),/192\.0\.2\.|198\.51\.100\./);
  assert.ok(!JSON.stringify(logs).includes(key));
  assert.ok(logs.some((l:any)=>l.event==='rate_limit'&&l.scope==='service'&&l.outcome==='throttled'));
});

test('portal endpoint coverage, limiter outage and unrelated routes',async t=>{
  const noFetch=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected upstream');});
  const dead={limit:async()=>{throw Error('private binding details');}};
  const env={ASSETS:assets,...rateBindings,SPORTS_CLIENT_RATE_LIMIT:dead};
  for(const [path,method] of [
    ['/api/markets/scan?provider=kalshi&league=nba&min=1&max=99','POST'],
    ['/api/games/deep-dive?league=nba&game=123','GET'],['/api/teams/deep-dive?league=nba&left=1&right=2','GET'],
    ['/api/games/analyze?league=nba&game=123','GET'],['/api/nba/compare?left=1&right=2','GET'],
    ['/api/nhl/xg-comparison?left=BOS&right=NYR','GET'],['/api/nations/scoreboard','GET'],
    ['/api/leagues/nhl/teams','GET'],['/api/leagues/nfl/compare?left=1&right=2','GET']
  ]){
    const response=await realWorker.fetch(request(path,method),env);
    assert.equal(response.status,503,path);assert.equal(response.headers.get('Retry-After'),'60');
    assert.equal((await response.json() as any).code,'RATE_LIMIT_UNAVAILABLE');
  }
  assert.equal((await realWorker.fetch(request('/api/nba/compare?left=1&right=2'),{ASSETS:assets})).status,503);
  for(const path of ['/health','/api/health','/api/nba/teams','/'])assert.equal((await realWorker.fetch(request(path),env)).status,200,path);
  assert.equal((await realWorker.fetch(request('/api/markets/scan','GET'),env)).status,405);
  assert.equal((await realWorker.fetch(request('/api/markets/scan?provider=unknown','POST'),env)).status,400);
  assert.equal(noFetch.mock.callCount(),0);
});

test('heavy provider and normal requests use separate budgets but common service/provider keys',async()=>{
  const {toolAction,webAction}=await import('./rate-limit.ts');
  assert.deepEqual(toolAction('scan_markets',{provider:'kalshi'}),webAction(request('/api/markets/scan','POST')));
  assert.deepEqual(toolAction('scan_markets',{provider:'novig'}),webAction(request('/api/markets/scan?provider=novig','POST')));
  assert.deepEqual(toolAction('get_scoreboard',{}),webAction(request('/api/games/analyze')));
  assert.deepEqual(toolAction('moneypuck_get_dataset_status',{}),webAction(request('/api/nhl/xg-comparison')));
  assert.deepEqual(toolAction('get_ufcstats_fighter',{}),{provider:'ufcstats',heavy:'ufcstats_browser'});
  assert.deepEqual(toolAction('get_ufcstats_snapshot',{}),{provider:'ufcstats'});
  assert.deepEqual(webAction(request('/api/games/deep-dive')),{provider:'espn',heavy:'deep_dive'});
  assert.equal(toolAction('get_health',{}),null);
});

test('web analysis and Deep Dive preserve safe typed ESPN failures, distinct from user auth', async t => {
  const logs: Record<string,unknown>[] = [];
  t.mock.method(console,'log',(entry:Record<string,unknown>)=>logs.push(entry));
  const cases: {kind:string; upstreamStatus?:number; response:()=>Response}[] = [
    {kind:'http',upstreamStatus:403,response:()=>new Response('private-provider-error',{status:403})},
    {kind:'http',upstreamStatus:429,response:()=>new Response('private-provider-error',{status:429})},
    {kind:'http',upstreamStatus:302,response:()=>new Response(null,{status:302,headers:{Location:'https://other.example/private'}})},
    {kind:'invalid_json',response:()=>new Response('private-provider-error')},
    {kind:'missing_body',response:()=>new Response(null)},
    {kind:'schema',response:()=>Response.json({header:{competitions:[{competitors:{}}]}})},
    {kind:'schema',response:()=>Response.json({errors:['private-provider-error']})},
    {kind:'oversize',response:()=>new Response('x'.repeat(4*1024*1024+1))},
    {kind:'timeout',response:()=>{throw new DOMException('private-provider-error','TimeoutError');}},
    {kind:'network',response:()=>{throw new Error('private-provider-error');}}
  ];
  let scenario=cases[0];
  const upstream=t.mock.method(globalThis,'fetch',async(url:RequestInfo|URL,init?:RequestInit)=>{
    assert.match(String(url),/\/summary\?event=123$/);
    assert.equal(init?.redirect,'manual');
    assert.ok(init?.signal);
    return scenario.response();
  });
  for(const path of ['/api/games/analyze','/api/games/deep-dive']){
    for(const item of cases){
      scenario=item;
      const response=await worker.fetch(request(path+'?league=nba&game=123'),{ASSETS:assets,DEEP_DIVE_ACCESS:'free'});
      assert.equal(response.status,502,item.kind);
      assert.match(response.headers.get('Cache-Control')??'',/no-store/);
      const payload=await response.json() as any;
      assert.equal(payload.errorCode,item.kind);
      assert.equal(payload.httpStatus,item.upstreamStatus);
      assert.equal(payload.source,'ESPN');
      assert.ok(Number.isFinite(Date.parse(payload.attemptedAt)));
      assert.doesNotMatch(JSON.stringify(payload),/private-provider-error|other\.example/);
      const event=logs.find(l=>l.requestId===response.headers.get(REQUEST_ID_HEADER)&&l.event==='provider_result');
      assert.equal(event?.outcome,'provider_error');
      assert.equal(event?.errorCode,item.kind);
      assert.equal(event?.httpStatus,item.upstreamStatus??null);
      assert.equal(event?.operation,path.endsWith('analyze')?'espn_read':'deep_dive');
    }
  }
  assert.equal(upstream.mock.callCount(),cases.length*2);
  assert.doesNotMatch(JSON.stringify(logs),/private-provider-error|other\.example/);
});

test('team Deep Dive reports typed identity mismatch instead of treating it as login failure',async t=>{
  t.mock.method(console,'log',()=>{});
  const calls:string[]=[];
  t.mock.method(globalThis,'fetch',async(url:RequestInfo|URL)=>{
    calls.push(String(url));
    return Response.json({team:{id:'999',displayName:'Incorrect identity'}});
  });
  const response=await worker.fetch(request('/api/teams/deep-dive?league=nhl&left=1&right=2'),{ASSETS:assets,DEEP_DIVE_ACCESS:'free'});
  assert.equal(response.status,502);
  const body=await response.json() as any;
  assert.equal(body.errorCode,'schema');
  assert.equal(body.source,'ESPN');
  assert.equal(calls.length,2);
  assert.ok(calls.every(url=>/\/teams\/[12]$/.test(url)));
});

test('web ESPN profile preserves cancellation and only exempts the exact NFL injury query from 4 MiB',async()=>{
  const {fetchEspnJson}=await import('../../sports-mcp-core/espn-service.ts');
  const base='https://site.api.espn.com/apis/site/v2/sports/football/nfl/';
  const payload=JSON.stringify({injuries:[],padding:'x'.repeat(5*1024*1024)});
  const fetcher=async()=>new Response(payload);
  assert.deepEqual((await fetchEspnJson(base+'injuries?limit=1000',fetcher,'web-analysis')).injuries,[]);
  await assert.rejects(fetchEspnJson(base+'injuries?limit=1001',fetcher,'web-analysis'),{kind:'oversize'});
  await assert.rejects(fetchEspnJson(base+'summary?event=123',fetcher,'web-analysis'),{kind:'oversize'});
  await assert.rejects(fetchEspnJson(base+'injuries?limit=1000',fetcher,'gateway'),{kind:'oversize'});
  const controller=new AbortController();
  const reason=new DOMException('User cancelled','AbortError');
  controller.abort(reason);
  let called=false;
  await assert.rejects(fetchEspnJson(base+'summary?event=123',async()=>{called=true;return new Response('{}');},'web-analysis',controller.signal),error=>error===reason);
  assert.equal(called,false);
  const midflight=new AbortController();
  await assert.rejects(fetchEspnJson(base+'summary?event=123',async(_url,init)=>{
    midflight.abort(reason);
    assert.equal(init?.signal?.reason,reason);
    throw reason;
  },'web-analysis',midflight.signal),error=>error===reason);
});
