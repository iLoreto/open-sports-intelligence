import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{service} from './index.ts';
const request=(name:string,args:Record<string,unknown>,origin?:string)=>new Request('https://sport.example/mcp',{method:'POST',headers:{'Content-Type':'application/json',...(origin?{Origin:origin}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
async function call(name:string,args:Record<string,unknown>,fetcher:typeof fetch){const r=await service.handle(request(name,args),fetcher);const p=(await r.json() as any).result;return {isError:p.isError,data:JSON.parse(p.content[0].text)};}
const event=(id:string,date:string,completed=true)=>({id,date,status:{type:{completed}},competitions:[{competitors:[{team:{id:'1',displayName:'Alpha'},homeAway:'home',score:'3'},{team:{id:'2',displayName:'Beta'},homeAway:'away',score:{value:1}}]}]});
test('history deduplicates completed events, excludes future/pre-game, computes form and H2H',async()=>{
 const events=[...Array.from({length:12},(_,i)=>event(String(i+1),'2025-12-'+String(i+1).padStart(2,'0')+'T00:00:00Z')),event('99','2025-12-31T00:00:00Z'),event('100','2025-12-20T00:00:00Z',false)];
 const urls:string[]=[];const fetcher:typeof fetch=async input=>{urls.push(String(input));assert.match(String(input),/\/teams\/[12]\/schedule\?season=202[45]/);return Response.json({events});};
 const form=await call('get_recent_form',{league:'nba',teamId:'1',season:2025,date:'20251230'},fetcher);
 assert.equal(form.isError,false);assert.equal(form.data.last5.wins,5);assert.equal(form.data.last10.sample,10);assert.equal(form.data.home.averageScored,3);assert.equal(form.data.away.sample,0);
 const h=await call('get_head_to_head',{league:'nba',leftId:'1',rightId:'2',season:2025,date:'20251230'},fetcher);
 assert.equal(h.data.sample,10);assert.equal(h.data.leftWins,10);assert.equal(urls.length,6);
});
test('scoreboard uses fixed league route and strips known market fields',async()=>{
 const r=await call('get_scoreboard',{league:'nba',date:'20251208'},async input=>{
  assert.equal(String(input),'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=20251208&limit=100');
  return Response.json({events:[{id:'1',odds:[{moneyline:50}],competitions:[{winprobability:[1],score:2}]}],pickcenter:[]});
 });
 assert.equal(r.isError,false);assert.deepEqual(r.data.data.events,[{id:'1',competitions:[{score:2}]}]);assert.ok(r.data.fetchedAt);
});
test('validation and upstream failure never fabricate data',async()=>{
 let calls=0;const upstream:typeof fetch=async()=>{calls++;return new Response('Unavailable',{status:503});};
 for(const args of [{league:'constructor',date:'20251208'},{league:'nba',date:'20250230'},{league:'nba',date:'20251208',url:'https://evil.example'}]){
  assert.equal((await call('get_scoreboard',args,upstream)).isError,true);
 }
 assert.equal(calls,0);assert.equal((await call('get_scoreboard',{league:'nba',date:'20251208'},upstream)).isError,true);
 assert.equal(calls,1);
});
test('partial history is labeled and service disabled by default',async()=>{
 const data=await call('get_recent_form',{league:'nba',teamId:'1',season:2025,date:'20251230'},async input=>String(input).endsWith('2024')?new Response('',{status:503}):Response.json({events:[event('1','2025-12-01T00:00:00Z')]}));
 assert.equal(data.isError,false);assert.equal(data.data.failedSources.length,1);
 assert.equal((await worker.fetch(request('get_health',{}),{})).status,503);
 assert.equal((await service.handle(request('get_health',{},'https://evil.example'))).status,403);
 const res=await service.handle(new Request('https://sport.example/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list'})}));
 const tools=(await res.json() as any).result.tools;assert.ok(tools.every((t:any)=>t.annotations.readOnlyHint));
});

test('NBA dedicated MCP uses the same bounded normalized provider contract',async()=>{
 const data={timestamp:'2026-12-18T12:00:00Z',injuries:[{id:'1',displayName:'Example Team',injuries:[{status:'Out',athlete:{firstName:'Example',lastName:'Player',team:{id:'1'}}}]}],padding:'x'.repeat(1250000)};
 const fetcher:typeof fetch=async input=>{assert.equal(input,'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries');return Response.json(data);};
 const r=await call('get_injuries',{league:'nba'},fetcher);
 assert.equal(r.isError,false);
 assert.equal(r.data.data.injuries[0].injuries[0].fullName,'Example Player');
 assert.equal(r.data.data.injuries[0].team,'Example Team');
 assert.equal(r.data.data.counts.returnedRecords,1);
 assert.doesNotMatch(JSON.stringify(r.data),/padding/);
 const failure=await call('get_injuries',{league:'nba'},async()=>new Response('',{status:429}));
 assert.equal(failure.isError,true);assert.equal(failure.data.errorCode,'http');assert.equal(failure.data.httpStatus,429);
});
