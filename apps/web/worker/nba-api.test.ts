import test from 'node:test';
import assert from 'node:assert/strict';
import realWorker from './index.ts';
const allow={limit:async()=>({success:true})};
const worker={fetch:(req:Request,env:Parameters<typeof realWorker.fetch>[1])=>realWorker.fetch(req,{
  SPORTS_CLIENT_RATE_LIMIT:allow,SPORTS_SERVICE_RATE_LIMIT:allow,SPORTS_PROVIDER_RATE_LIMIT:allow,SPORTS_HEAVY_RATE_LIMIT:allow,...env
})};

const assets = { fetch: async () => new Response('asset') };
const request = (path: string) => new Request('https://example.test' + path);

test('ESPN-only NBA comparison returns completed-game statistics without credentials', async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async input => {
    calls.push(String(input));
    assert.match(String(input), /site\.api\.espn\.com/);
    const events = [
      { id: '1001', date: '2026-11-01T20:00:00Z', status: { type: { completed: true } }, competitions: [{ competitors: [
        { homeAway: 'home', team: { abbreviation: 'BOS' }, score: '110' },
        { homeAway: 'away', team: { abbreviation: 'CLE' }, score: '100' }
      ] }] },
      { id: '1002', date: '2026-11-03T20:00:00Z', status: { type: { completed: true } }, competitions: [{ competitors: [
        { homeAway: 'home', team: { abbreviation: 'CLE' }, score: '105' },
        { homeAway: 'away', team: { abbreviation: 'BOS' }, score: '99' }
      ] }] }
    ];
    return Response.json({ events });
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
    assert.ok(calls.length > 0);
    assert.ok(calls.every(url => url.includes('site.api.espn.com')));
  } finally { globalThis.fetch = originalFetch; }
});

test('ESPN upstream failures produce 502, not fabricated results', async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async input => {
    const url = String(input);
    calls.push(url);
    // Make the sibling complete later to expose early-rejection races.
    if (url.includes('/cle/')) await new Promise(resolve => setTimeout(resolve, 25));
    return new Response('Unavailable', { status: 503 });
  };
  try {
    const response = await worker.fetch(request('/api/nba/compare?left=2&right=6&sample=5'), { ASSETS: assets });
    assert.equal(response.status, 502);
    assert.match((await response.json() as any).message, /503/);
    assert.equal(calls.length, 4, 'Both bounded retries must finish before returning');
    assert.equal(calls.filter(url => url.includes('/bos/')).length, 2);
    assert.equal(calls.filter(url => url.includes('/cle/')).length, 2);
  } finally { globalThis.fetch = originalFetch; }
});

test('obsolete secret configuration endpoint is not available', async () => {
  const response = await worker.fetch(request('/api/nba/config-status'), { ASSETS: assets });
  assert.equal(response.status, 404);
});

test('NBA comparison retries a transient 520 and avoids unnecessary older schedules', async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  const count = new Map<string, number>();
  const now = new Date();
  const season = now.getUTCFullYear() + (now.getUTCMonth() >= 8 ? 1 : 0);
  const events = Array.from({ length: 5 }, (_, i) => ({
    id: String(2001 + i), date: new Date(now.getTime() - (i + 1) * 86400000).toISOString(),
    status: { type: { completed: true } },
    competitions: [{ competitors: [
      { homeAway: 'home', team: { abbreviation: 'DEN' }, score: '110' },
      { homeAway: 'away', team: { abbreviation: 'CHA' }, score: '100' }
    ] }]
  }));
  globalThis.fetch = async input => {
    const url = String(input);
    calls.push(url);
    assert.equal(new URL(url).searchParams.get('season'), String(season));
    count.set(url, (count.get(url) || 0) + 1);
    if (url.includes('/den/') && count.get(url) === 1) return new Response('Transient origin error', { status: 520 });
    return Response.json({ events });
  };
  try {
    const response = await worker.fetch(request('/api/nba/compare?left=8&right=4&sample=5'), { ASSETS: assets });
    assert.equal(response.status, 200);
    const body = await response.json() as any;
    assert.equal(body.left.games, 5);
    assert.equal(body.right.games, 5);
    assert.equal(body.partial, false);
    assert.equal(calls.length, 3);
    assert.equal(count.size, 2);
  } finally { globalThis.fetch = originalFetch; }
});

test('NBA comparison does not retry permanent upstream denial or replace it with old data', async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async input => {
    calls.push(String(input));
    return new Response('Forbidden', { status: 403 });
  };
  try {
    const response = await worker.fetch(request('/api/nba/compare?left=8&right=4&sample=5'), { ASSETS: assets });
    assert.equal(response.status, 502);
    assert.match((await response.json() as any).message, /403/);
    assert.equal(calls.length, 2);
  } finally { globalThis.fetch = originalFetch; }
});

