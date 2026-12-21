import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectMarketPage, probeNovig } from './verify-novig-public.mjs';

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const page = () => ({ items: [{ marketId: id(1), eventId: id(2), marketType: 'MONEY',
  status: 'OPEN', startsTs: 1800000000000, outcomes: [
    { outcomeId: id(3), name: 'Fixture A', last: '0.550', bid: { price: '0.540', qty: 10 } },
    { outcomeId: id(4), name: 'Fixture B', last: '0.450' }
  ] }], next: 'opaque-fixture-cursor' });
const json = value => Response.json(value);
const probe = response => probeNovig({ fetcher: async () => response });

test('fixture quote fields and cursor are distinguished from trade availability', () => {
  assert.deepEqual(inspectMarketPage(page()), { markets: 1, quoteFields: 3, hasNextPage: true });
});
test('production GET uses fixed host, no credentials, bounded page, no redirects', async () => {
  const r = await probeNovig({ fetcher: async (url, opts) => {
    assert.equal(url, 'https://api.novig.com/v3/public/catalog/markets?limit=5');
    assert.equal(opts.method, 'GET');
    assert.deepEqual(opts.headers, { Accept: 'application/json' });
    assert.equal(opts.redirect, 'error');
    assert.ok(opts.signal instanceof AbortSignal);
    return json(page());
  } });
  assert.equal(r.environment, 'production'); assert.equal(r.status, 200); assert.equal(r.quoteFields, 3);
  assert.ok(Number.isFinite(Date.parse(r.retrievedAt)));
});
test('paper is explicit and cannot be mistaken for production', async () => {
  const r = await probeNovig({ environment: 'paper', fetcher: async url => {
    assert.equal(new URL(url).origin, 'https://api.paper.novig.com'); return json(page());
  } });
  assert.equal(r.environment, 'paper');
  await assert.rejects(probeNovig({ environment: 'https://evil.invalid', fetcher: () => assert.fail('unexpected fetch') }), /Unsupported environment/);
});
for (const status of [301, 400, 401, 403, 404, 429, 451, 500, 503]) {
  test('HTTP ' + status + ' fails without retry or false success', async () => {
    let calls = 0;
    await assert.rejects(probeNovig({ fetcher: async () => {
      calls++; return new Response(null, { status });
    } }), new RegExp('HTTP ' + status));
    assert.equal(calls, 1);
  });
}
test('network or timeout failure propagates', async () => {
  await assert.rejects(probeNovig({ fetcher: async () => { throw new Error('timeout'); } }), /timeout/);
});
test('wrong content type, malformed JSON and oversized body fail', async () => {
  await assert.rejects(probe(new Response('<html>error</html>')), /content type/);
  await assert.rejects(probe(new Response('{bad', { headers: { 'Content-Type': 'application/json' } })), /Invalid JSON/);
  await assert.rejects(probe(new Response(' '.repeat(262145), { headers: { 'Content-Type': 'application/json' } })), /exceeds/);
});
test('empty and unquoted pages cannot pass live price verification', async () => {
  await assert.rejects(probe(json({ items: [] })), /No quoted markets/);
  const p = page(); p.items[0].outcomes.forEach(o => { delete o.last; delete o.bid; });
  assert.equal(inspectMarketPage(p).quoteFields, 0);
  delete p.next;
  await assert.rejects(probe(json(p)), /No quoted markets/);
});
test('missing or malformed identity, invalid cursor, duplicates and over-limit rejected', () => {
  for (const mutate of [
    p => { delete p.items[0].eventId; },
    p => { p.items[0].marketId = 'not-id'; },
    p => { p.items[0].startsTs = '1800000000000'; },
    p => { p.next = 42; },
    p => { p.items.push(p.items[0]); },
    p => { p.items[0].outcomes[1].outcomeId = p.items[0].outcomes[0].outcomeId; },
    p => { p.items = Array(6).fill(p.items[0]); }
  ]) { const p = page(); mutate(p); assert.throws(() => inspectMarketPage(p), /Invalid/); }
});
test('invalid price formats fail rather than coercing or inventing prices', () => {
  for (const v of ['-0.1', '1.01', '55', 'NaN', '', ' 0.5', 0.55, false]) {
    const p = page(); p.items[0].outcomes[0].last = v;
    assert.throws(() => inspectMarketPage(p), /Invalid last price/);
  }
  const p = page(); p.items[0].outcomes[0].bid.qty = 0;
  assert.throws(() => inspectMarketPage(p), /Invalid bid/);
});
test('zero and one are valid decimal boundary quotes, absent values stay absent', () => {
  const p = page(); p.items[0].outcomes[0].last = '0'; p.items[0].outcomes[1].last = '1.000';
  delete p.items[0].outcomes[0].bid;
  assert.equal(inspectMarketPage(p).quoteFields, 2);
});

test('unquoted first page follows the opaque provider cursor and finds real quotes', async () => {
  const first = page(); first.items[0].outcomes.forEach(o => { delete o.last; delete o.bid; });
  const calls = [];
  const result = await probeNovig({ fetcher: async url => {
    calls.push(url);
    return json(calls.length === 1 ? first : page());
  } });
  assert.equal(calls.length, 2);
  assert.equal(new URL(calls[1]).searchParams.get('after'), first.next);
  assert.equal(new URL(calls[1]).origin, 'https://api.novig.com');
  assert.equal(result.pages, 2);
  assert.equal(result.quoteFields, 3);
});
test('unquoted pagination remains a failure and stops after three pages', async () => {
  let calls = 0;
  await assert.rejects(probeNovig({ fetcher: async () => {
    calls++; return json({items: [], next: 'cursor-' + calls});
  } }), /No quoted markets.*3 pages/);
  assert.equal(calls, 3);
});
test('repeated cursor is rejected instead of looping', async () => {
  let calls = 0;
  await assert.rejects(probeNovig({ fetcher: async () => {
    calls++; return json({items: [], next: 'same'});
  } }), /Repeated catalog cursor/);
  assert.equal(calls, 2);
});
