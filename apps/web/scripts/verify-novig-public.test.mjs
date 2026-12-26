import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectMarketPage, probeNovig, probeNflContract } from './verify-novig-public.mjs';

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


const observationTime = 1800000000000;
const nflPage = () => ({items:[{marketId:id(1),eventId:id(2),marketType:'MONEY',status:'OPEN',
  startsTs:observationTime+3600000,voids:'FMV',strike:'0',description:'Fixture NFL winner',
  outcomes:[{outcomeId:id(3),name:'BUF',side:'HOME',status:'TBD',subjectId:id(5),last:'0.58',bid:{price:'0.595',qty:150}},
    {outcomeId:id(4),name:'KC',side:'AWAY',status:'TBD',subjectId:id(6),last:'0.42',bid:{price:'0.395',qty:250}}]}]});
const nflEvent = () => ({eventId:id(2),league:'NFL',sport:'FOOTBALL',status:'OPEN_PREGAME',startsTs:observationTime+3600000,description:'Fixture'});
test('NFL proof captures bounded real-shape fields without inferring approval or transmitting credentials', async () => {
  const calls=[];
  const result=await probeNflContract({now:observationTime,fetcher:async (raw,init)=>{
    const url=new URL(raw);calls.push(url.pathname);
    assert.equal(url.origin,'https://api.novig.com');
    assert.equal(init.method,'GET');assert.equal(init.redirect,'error');
    assert.deepEqual(init.headers,{Accept:'application/json'});
    assert.ok(init.signal instanceof AbortSignal);
    if(url.pathname.endsWith('/markets')){
      assert.equal(url.searchParams.get('league'),'NFL');assert.equal(url.searchParams.get('marketType'),'MONEY');
      assert.equal(url.searchParams.get('limit'),'5');
      assert.equal(Number(url.searchParams.get('startsBefore'))-observationTime,7*86400000);
      return json(nflPage());
    }
    assert.equal(url.pathname,'/v3/public/catalog/events/'+id(2));
    return json({...nflEvent(),privateField:'not logged'});
  }});
  assert.equal(result.verifiedShape,true);assert.equal(result.samples.length,1);
  assert.deepEqual(result.samples[0].market.outcomes[0].bid,{price:'0.595',qty:150});
  assert.equal(result.samples[0].event.privateField,undefined);
  assert.equal(calls.length,2);
});
test('NFL proof does not verify empty, malformed, missing-bid, crossed or wrong-settlement samples', async()=>{
  for(const mutate of [
    p=>p.items.length=0,
    p=>p.items[0].voids='PUSH',
    p=>p.items[0].marketType='SPREAD',
    p=>p.items[0].outcomes[1].side='HOME',
    p=>delete p.items[0].outcomes[1].bid,
    p=>p.items[0].outcomes[1].bid.price='0.500',
    p=>p.items[0].startsTs=observationTime+8*86400000
  ]){
    const p=nflPage();mutate(p);let count=0;
    const result=await probeNflContract({now:observationTime,fetcher:async()=>{count++;return json(p);}});
    assert.equal(result.verifiedShape,false);assert.equal(count,1);assert.equal(result.eventReads,0);
  }
});
test('NFL proof rejects event identity drift and stops on provider denial or throttling', async()=>{
  for(const mutate of [e=>e.league='NHL',e=>e.sport='BASKETBALL',e=>e.startsTs++,e=>e.eventId=id(7),e=>e.status='SETTLED']){
    const e=nflEvent();mutate(e);
    await assert.rejects(probeNflContract({now:observationTime,fetcher:async raw=>json(raw.includes('/markets?')?nflPage():e)}),/identity/);
  }
  for(const status of [403,429]){
    let count=0;
    await assert.rejects(probeNflContract({now:observationTime,fetcher:async()=>{count++;return new Response(null,{status});}}),new RegExp('HTTP '+status));
    assert.equal(count,1);
  }
});
