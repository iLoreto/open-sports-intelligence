import assert from 'node:assert/strict';
import test from 'node:test';
import {readEspn, fetchEspnJson, EspnResponseError} from '../../sports-mcp-core/espn-service.ts';
import {createMcp,espn,tool} from '../../sports-mcp-core/transport.ts';

const args={league:'nba',date:'20261218'};
const url='https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=20261218&limit=100';
const cases=[
  ['http',async()=>new Response('private upstream body',{status:403}),403],
  ['http',async()=>new Response('rate limited',{status:429}),429],
  ['timeout',async()=>{throw new DOMException('private timeout details','TimeoutError');},undefined],
  ['network',async()=>{throw new TypeError('private network details');},undefined],
  ['invalid_json',async()=>new Response('{bad json'),undefined],
  ['missing_body',async()=>new Response(null,{status:204}),undefined],
  ['schema',async()=>Response.json({errors:['private provider body']}),undefined],
  ['oversize',async()=>new Response(JSON.stringify({events:[],padding:'x'.repeat(1024*1024)})),undefined],
  ['network',async()=>new Response(new ReadableStream({start(controller){controller.error(new Error('private stream details'));}})),undefined]
] as const;

for(const [code,make,status] of cases){
  test('shared ESPN error '+code+' '+(status??''),async()=>{
    let calls=0;
    const fetcher:typeof fetch=async()=>{calls++;return make();};
    const result=await readEspn('get_scoreboard',args,fetcher);
    assert.equal(result.ok,false);
    if(result.ok)throw Error('Expected provider error');
    assert.equal(result.value.errorCode,code);
    assert.equal(result.value.httpStatus,status);
    assert.equal(result.value.source,url);
    assert.ok(Number.isFinite(Date.parse(result.value.fetchedAt!)));
    assert.doesNotMatch(JSON.stringify(result.value),/private/);
    await assert.rejects(fetchEspnJson(url,fetcher,'dedicated'),error=>
      error instanceof EspnResponseError&&error.kind===code&&error.status===status);
    const handler=createMcp('fixture',[tool('fetch','fixture',{},[])],(_name,_args,f)=>espn(url,f));
    const request=new Request('https://fixture.invalid/mcp',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'fetch',arguments:{}}})});
    const response=await handler(request,fetcher);
    const rpc=(await response.json() as any).result;
    assert.equal(rpc.isError,true);
    const detail=JSON.parse(rpc.content[0].text);
    assert.equal(detail.errorCode,code);
    assert.equal(detail.httpStatus,status);
    assert.doesNotMatch(JSON.stringify(detail),/private/);
    assert.equal(calls,3,'one request per invocation; no implicit retries');
  });
}

test('scoreboard distinguishes valid empty from missing schema',async()=>{
  const empty=await readEspn('get_scoreboard',args,async()=>Response.json({events:[]}));
  assert.equal(empty.ok,true);
  if(empty.ok)assert.deepEqual(empty.value.data.events,[]);
  const invalid=await readEspn('get_scoreboard',args,async()=>Response.json({}));
  assert.equal(invalid.ok,false);
  if(!invalid.ok)assert.equal(invalid.value.errorCode,'schema');
});
