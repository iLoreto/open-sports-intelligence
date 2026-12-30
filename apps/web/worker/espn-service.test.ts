import assert from 'node:assert/strict';
import test from 'node:test';
import {readEspn, fetchEspnJson, EspnResponseError, readLimited} from '../../sports-mcp-core/espn-service.ts';
import {createMcp,espn,tool} from '../../sports-mcp-core/transport.ts';

const args={league:'nba',date:'20261218'};
const url='https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=20261218&limit=100';
test('bounded provider stream decodes once, preserves split UTF-8 and cancels oversized bodies',async t=>{
 const value=JSON.stringify({events:[{name:'Montréal 🏒'}],padding:'x'.repeat(1024*1024)});
 const bytes=new TextEncoder().encode('\uFEFF'+value);
 const decoder=TextDecoder.prototype.decode;let decodes=0;
 t.mock.method(TextDecoder.prototype,'decode',function(this:TextDecoder,...args:Parameters<TextDecoder['decode']>){decodes++;return decoder.apply(this,args);});
 const stream=new ReadableStream<Uint8Array>({start(c){
  // Split the BOM and multibyte team text across individual chunks, then use
  // many realistic provider stream chunks for the megabyte-scale remainder.
  for(let i=0;i<64;i++)c.enqueue(bytes.subarray(i,i+1));
  for(let i=64;i<bytes.length;i+=4096)c.enqueue(bytes.subarray(i,i+4096));c.close();
 }});
 assert.equal(await readLimited(stream,bytes.byteLength),value);assert.equal(decodes,1);
 let cancelled=false;
 const oversized=new ReadableStream<Uint8Array>({pull(c){c.enqueue(new Uint8Array(10));},cancel(){cancelled=true;}});
 await assert.rejects(readLimited(oversized,9),/Payload exceeds size limit/);assert.equal(cancelled,true);assert.equal(decodes,1,'never decode rejected oversized bodies');
});
test('bounded reader copies borrowed stream chunks and handles many small chunks',async()=>{
 const borrowed=new Uint8Array(1);let i=0;
 const stream=new ReadableStream<Uint8Array>({pull(c){
  if(i===20000){c.close();return;}
  borrowed[0]=97+(i++%3);c.enqueue(borrowed);
 }},{highWaterMark:0});
 assert.equal(await readLimited(stream,20000),'abc'.repeat(6666)+'ab');
});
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

const injuryUrl='https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries';
const injury={status:'Out',date:'2026-12-18T04:43Z',athlete:{firstName:'Example',lastName:'Player',displayName:'E. Player',position:{displayName:'Guard'},team:{id:'1',logos:[{href:'https://fixture.invalid/logo'}]},notes:['private nested payload']},details:{type:'Ankle',returnDate:'2026-12-22'},odds:{moneyline:42}};
const group={id:'1',displayName:'Example Team',injuries:[injury]};
test('NBA injuries above both legacy input caps normalize with coverage and no nested payload',async()=>{
 const result=await readEspn('get_injuries',{league:'nba'},async input=>{
  assert.equal(input,injuryUrl);
  return Response.json({timestamp:'2026-12-18T12:00:00Z',injuries:[group],padding:'x'.repeat(1250000)});
 });
 assert.equal(result.ok,true);
 if(!result.ok)throw Error('Expected normalized results');
 assert.deepEqual(result.value.data.injuries,[{teamId:'1',team:'Example Team',injuries:[{fullName:'Example Player',position:'Guard',status:'Out',reportedAt:'2026-12-18T04:43Z',injuryType:'Ankle',location:null,side:null,detail:null,reportedReturnDate:'2026-12-22'}]}]);
 assert.equal(result.value.data.partial,false);
 assert.doesNotMatch(JSON.stringify(result.value),/private nested|moneyline|padding|logo/);
 assert.equal(result.value.data.providerTimestamp,'2026-12-18T12:00:00Z');
});
test('NBA injury schema, empty records, and mismatched identities are distinguished',async()=>{
 const call=async(data:unknown)=>readEspn('get_injuries',{league:'nba'},async()=>Response.json(data));
 const invalid=await call({});assert.equal(invalid.ok,false);
 if(!invalid.ok)assert.equal(invalid.value.errorCode,'schema');
 const empty=await call({injuries:[]});assert.ok(empty.ok);
 if(empty.ok)assert.equal(empty.value.data.partial,false);
 const partial=await call({injuries:[{...group,injuries:[injury,{...injury,athlete:{...injury.athlete,team:{id:'2'}}},{status:'Out'}]},null]});
 assert.ok(partial.ok);
 if(partial.ok){assert.equal(partial.value.data.partial,true);assert.deepEqual(partial.value.data.counts,{providerGroups:2,returnedGroups:1,invalidGroups:1,providerRecords:3,returnedRecords:1,omittedRecords:2});}
});
test('NBA allowance is route-specific and input and normalized output remain bounded',async()=>{
 const call=async(data:unknown)=>readEspn('get_injuries',{league:'nba'},async()=>Response.json(data));
 for(const data of [{injuries:[],padding:'x'.repeat(4*1024*1024)}, {injuries:[{...group,injuries:Array.from({length:2000},()=>injury)}]}]){
  const r=await call(data);assert.equal(r.ok,false);if(!r.ok)assert.equal(r.value.errorCode,'oversize');
 }
 const other=await readEspn('get_injuries',{league:'wnba'},async()=>Response.json({injuries:[],padding:'x'.repeat(600000)}));
 assert.equal(other.ok,false);if(!other.ok)assert.equal(other.value.errorCode,'oversize');
});

for(const [league,path,size] of [['nfl','football/nfl',8775909],['nhl','hockey/nhl',1002981],['mlb','baseball/mlb',1630138]] as const){
 test(league+' measured-size injury response uses normalized team contract',async()=>{
  const url='https://site.api.espn.com/apis/site/v2/sports/'+path+'/injuries';
  let calls=0;
  const r=await readEspn('get_injuries',{league},async input=>{
   calls++;assert.equal(input,url);
   return Response.json({timestamp:'2026-12-18T12:00:00Z',injuries:[{...group,injuries:[{...injury,status:'Active'},injury]}],padding:'x'.repeat(size)});
  });
  assert.ok(r.ok);
  if(r.ok){
   assert.deepEqual(r.value.data.counts,{providerGroups:1,returnedGroups:1,invalidGroups:0,providerRecords:2,returnedRecords:2,omittedRecords:0});
   assert.equal((r.value.data.injuries as any)[0].injuries[0].status,'Active');
   assert.match(r.value.coverage,new RegExp(league.toUpperCase()));
   assert.doesNotMatch(JSON.stringify(r.value),/padding|moneyline|private nested/);
  }
  assert.equal(calls,1);
 });
 test(league+' injury cap remains bounded',async()=>{
  const cap=(league==='nfl'?12:4)*1024*1024;
  const r=await readEspn('get_injuries',{league},async()=>Response.json({injuries:[],padding:'x'.repeat(cap)}));
  assert.equal(r.ok,false);
  if(!r.ok)assert.equal(r.value.errorCode,'oversize');
 });
}
test('non-injury NFL routes and modified injury URLs retain legacy limits',async()=>{
 const fetcher:typeof fetch=async()=>Response.json({events:[],padding:'x'.repeat(2*1024*1024)});
 const r=await readEspn('get_scoreboard',{league:'nfl',date:'20261218'},fetcher);
 assert.equal(r.ok,false);if(!r.ok)assert.equal(r.value.errorCode,'oversize');
 await assert.rejects(fetchEspnJson('https://site.api.espn.com/apis/site/v2/sports/football/nfl/injuries?limit=1000',fetcher,'dedicated'),e=>e instanceof EspnResponseError&&e.kind==='oversize');
});
test('shared dedicated team adapter matches gateway injury contract for measured leagues',async()=>{
 const {teamService}=await import('../../sports-mcp-core/team-service.ts');
 const service=teamService('fixture',{nfl:'football/nfl',nhl:'hockey/nhl',mlb:'baseball/mlb'},false);
 for(const league of ['nfl','nhl','mlb']){
  const fetcher:typeof fetch=async()=>Response.json({injuries:[group],timestamp:'2026-12-18T12:00:00Z'});
  const a=await readEspn('get_injuries',{league},fetcher);
  assert.ok(a.ok);
  const b=await service.execute('get_injuries',{league},fetcher);
  if(a.ok){assert.equal(b.source,a.value.source);assert.deepEqual(b.data,a.value.data);}
 }
});

test('payload observer preserves parse, size limits and profile isolation',async()=>{
 const sampleUrl='https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/summary?event=100';
 const stages: {stage:string;payloadBytes:number|null;limitBytes:number;httpStatus:number}[]=[];
 const observer=(row:typeof stages[number])=>{stages.push(row);};
 const original={name:'Montréal 🏒'};
 const bytes=new TextEncoder().encode(JSON.stringify(original));
 const fetcher=async()=>new Response(bytes);
 assert.deepEqual(await fetchEspnJson(sampleUrl,fetcher,'web-analysis',undefined,observer),original);
 assert.deepEqual(stages.map(r=>r.stage),['body_ready','parse_start','parse_end']);
 assert.ok(stages.every(r=>r.payloadBytes===bytes.byteLength&&r.limitBytes===4*1024*1024));
 stages.length=0;
 assert.deepEqual(await fetchEspnJson(sampleUrl,fetcher,'gateway',undefined,observer),original);
 assert.equal(stages.length,0);
 assert.deepEqual(await fetchEspnJson(sampleUrl,fetcher,'web-analysis',undefined,()=>{throw Error('observer unavailable');}),original);
 await assert.rejects(fetchEspnJson(sampleUrl,async()=>new Response('{private malformed'),'web-analysis',undefined,observer),e=>e instanceof EspnResponseError&&e.kind==='invalid_json');
 assert.deepEqual(stages.map(r=>r.stage),['body_ready','parse_start','parse_error']);
 stages.length=0;
 await assert.rejects(fetchEspnJson(sampleUrl,async()=>new Response(new Uint8Array(4*1024*1024+1)),'web-analysis',undefined,observer),e=>e instanceof EspnResponseError&&e.kind==='oversize');
 assert.deepEqual(stages.map(r=>[r.stage,r.payloadBytes]),[['oversize',null]]);
 stages.length=0;
 const denied=new Response('private error',{status:403});
 await assert.rejects(fetchEspnJson(sampleUrl,async()=>denied,'web-analysis',undefined,observer),e=>e instanceof EspnResponseError&&e.kind==='http'&&e.status===403);
 assert.deepEqual(stages.map(r=>[r.stage,r.payloadBytes]),[['http_error',null]]);
 assert.equal(denied.bodyUsed,false);
});
