import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyNovigWorker } from './novig-contract-preview.ts';
const preview='https://deadbeef-open-sports-intelligence.iloreto97.workers.dev/api/markets/novig-contract';
const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
test('preview probe has fixed host, GET-only upstream and sanitized event/market data',async()=>{
 const calls:URL[]=[];
 const response=await verifyNovigWorker(new Request(preview,{method:'POST',body:''}),async(input,init)=>{
  const url=new URL(String(input));calls.push(url);
  assert.equal(url.origin,'https://api.novig.com');
  assert.equal(init?.method,'GET');assert.equal(init?.redirect,'manual');assert.deepEqual(init?.headers,{Accept:'application/json'});
  if(url.pathname.endsWith('/types/leagues'))return Response.json(['NBA','League With Spaces','Other / Name']);
  if(url.pathname.endsWith('/catalog/markets')){
   if(!url.searchParams.has('league')) return Response.json({items:[]});
   assert.equal(url.searchParams.get('league'),'NBA');assert.equal(url.searchParams.get('marketType'),'MONEY');
   return Response.json({items:[{marketId:id(1),eventId:id(2),marketType:'MONEY',status:'OPEN',startsTs:Date.now()+1000,privateField:'not returned',
    outcomes:[{outcomeId:id(3),name:'Fixture A',side:'HOME',bid:{price:'0.5',qty:5}},{outcomeId:id(4),name:'Fixture B',side:'AWAY'}]}]});
  }
  return Response.json({eventId:id(2),league:'NBA',game:{homeCompetitorId:id(5),awayCompetitorId:id(6)},privateField:'not returned'});
 });
 assert.equal(response.status,200);
 const body=await response.json() as any;assert.equal(body.verified,true);assert.equal(body.samples.length,3);assert.equal(body.samples[1].kind,'league_response_shape');
 assert.equal(body.samples[2].markets[0].privateField,undefined);assert.equal(body.samples[2].events[0].privateField,undefined);
 assert.equal(calls.length,4);
});
test('production and non-preview hosts cannot run probe; no user-supplied params or bodies',async()=>{
 const never=async()=>{throw Error('unexpected fetch');};
 for(const url of ['https://open-sports-intelligence.iloreto97.workers.dev/api/markets/novig-contract','https://attacker.invalid/api/markets/novig-contract'])
  assert.equal((await verifyNovigWorker(new Request(url,{method:'POST'}),never)).status,404);
 assert.equal((await verifyNovigWorker(new Request(preview),never)).status,405);
 assert.equal((await verifyNovigWorker(new Request(preview+'?url=https://evil.invalid',{method:'POST'}),never)).status,400);
 assert.equal((await verifyNovigWorker(new Request(preview,{method:'POST',body:'x'}),never)).status,400);
});
test('provider denial and absence of quote data are blocked, never synthesized',async()=>{
 const r=await verifyNovigWorker(new Request(preview,{method:'POST'}),async()=>new Response(null,{status:403}));
 assert.equal(r.status,502);assert.equal((await r.json() as any).verified,false);
 const empty=await verifyNovigWorker(new Request(preview,{method:'POST'}),async input=>Response.json(String(input).endsWith('/types/leagues')?['NBA']:{items:[]}));
 assert.equal(empty.status,502);
});

test('a non-array league response remains a blocking schema mismatch and exposes only shape',async()=>{
 const response=await verifyNovigWorker(new Request(preview,{method:'POST'}),async input=>
   Response.json(String(input).endsWith('/types/leagues')?{leagues:['NBA'],privateField:'never serialize this value'}:{items:[]}));
 assert.equal(response.status,502);
 const body=await response.json() as any;
 assert.equal(body.error,'Unexpected league list');
 assert.equal(body.samples[1].kind,'league_response_shape');
 assert.equal(body.samples[1].shape.kind,'object');
 assert.equal(body.samples[1].shape.keys.includes('leagues'),true);
 assert.equal(JSON.stringify(body).includes('never serialize this value'),false);
});
