import test from 'node:test';
import assert from 'node:assert/strict';
import { probe } from './ufc-espn-discovery.mjs';

const candidate = { name:'fixture', url:'https://site.web.api.espn.com/apis/common/v3/sports/mma/ufc/athletes/2504169' };
test('discovery records response shape and identity, not full body or inferred metrics',async()=>{
  const result=await probe(candidate,async(url,options)=>{
    assert.equal(url,candidate.url);assert.equal(options.redirect,'manual');assert.ok(options.signal);
    return Response.json({athlete:{id:'2504169',fullName:'Charles Oliveira',unrelated:'not emitted'},events:[{}]});
  });
  assert.equal(result.status,'candidate-json');assert.equal(result.identity,'matches');
  assert.deepEqual(result.arrayLengths,{events:1});
  assert.ok(!JSON.stringify(result).includes('not emitted'));
  assert.equal(result.source,candidate.url);assert.ok(result.fetchedAt);
});
test('discovery distinguishes missing identity and identity mismatch',async()=>{
  for(const [data,expected] of [[{categories:[]},'not-reported'],[{athlete:{id:'9'}},'mismatch']]){
    assert.equal((await probe(candidate,async()=>Response.json(data))).identity,expected);
  }
});
test('discovery reports HTTP, redirects, invalid JSON, schema errors and oversize explicitly',async()=>{
  for(const [make,status] of [
    [()=>new Response('not found',{status:404}),'http-error'],
    [()=>Response.redirect('https://example.invalid',302),'http-error'],
    [()=>new Response('{bad'),'invalid-json'],
    [()=>Response.json({error:'bad'}),'unexpected-schema'],
    [()=>Response.json([]),'unexpected-schema'],
    [()=>new Response('x'.repeat(512*1024+1)),'oversize'],
    [()=>new Response(null),'missing-body'],
  ]){
    assert.equal((await probe(candidate,async()=>make())).status,status);
  }
  assert.equal((await probe(candidate,async()=>{throw new DOMException('timeout','TimeoutError');})).status,'timeout');
  assert.equal((await probe(candidate,async()=>{throw Error('network');})).status,'unavailable');
});
