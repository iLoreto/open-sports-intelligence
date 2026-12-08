import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{service,singles} from './index.ts';
const req=(name:string,args:Record<string,unknown>,origin?:string)=>new Request('https://tennis.example/mcp',{method:'POST',headers:{'Content-Type':'application/json',...(origin?{Origin:origin}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
async function call(name:string,args:Record<string,unknown>,fetcher:typeof fetch){const r=await service.handle(req(name,args),fetcher);const p=(await r.json() as any).result;return {isError:p.isError,data:JSON.parse(p.content[0].text)};}
const match=(id:string,completed=true)=>({id,date:'2025-12-08T12:00:00Z',status:{type:{completed}},competitors:[{athlete:{id:'1',displayName:'Alpha'},winner:true,linescores:[{value:6}]},{athlete:{id:'2',displayName:'Beta'},winner:false,linescores:[{value:2}]}],statistics:{odds:[1],aces:3}});
const fixture={events:[{name:'Fixture tournament',surface:'Clay',groupings:[{grouping:{displayName:"Men's Singles"},competitions:[match('10'),match('11',false)]},{grouping:{displayName:"Men's Doubles"},competitions:[match('99')]}]}]};
test('nested singles scoreboard parses set scores and excludes doubles and odds',async()=>{
 const rows=singles(fixture);
 assert.equal(rows.length,2);assert.equal(rows[0].players[0].id,'1');assert.equal(rows[0].surface,'Clay');assert.deepEqual(rows[0].statistics,{aces:3});
 const r=await call('get_scoreboard',{tour:'atp',date:'20251208'},async input=>{assert.match(String(input),/tennis\/atp\/scoreboard\?dates=20251208/);return Response.json(fixture);});
 assert.equal(r.isError,false);assert.equal(r.data.matchCount,2);assert.match(r.data.coverage,/Challenger/);
});
test('bounded completed match history and H2H use explicit winners only',async()=>{
 const f:typeof fetch=async input=>{assert.match(String(input),/dates=20251201-20251208/);return Response.json(fixture);};
 const r=await call('get_recent_form',{tour:'atp',playerId:'1',from:'20251201',date:'20251208'},f);
 assert.equal(r.data.sample,1);assert.equal(r.data.wins,1);
 const h=await call('get_head_to_head',{tour:'atp',leftId:'1',rightId:'2',from:'20251201',date:'20251208'},f);
 assert.equal(h.data.leftWins,1);assert.equal(h.data.rightWins,0);
});
test('invalid inputs fail before fetch and missing data stays unavailable',async()=>{
 let calls=0;const f:typeof fetch=async()=>{calls++;return Response.json({events:[]});};
 const args={tour:'atp',playerId:'1',from:'20250101',date:'20251208'};
 assert.equal((await call('get_recent_form',args,f)).isError,true);
 assert.equal((await call('get_scoreboard',{tour:'itf',date:'20251208'},f)).isError,true);
 assert.equal(calls,0);
 assert.equal((await call('get_match_details',{tour:'atp',date:'20251208',matchId:'9'},f)).isError,true);
 assert.equal(calls,1);
});
test('disabled service and origin checks',async()=>{
 assert.equal((await worker.fetch(req('get_health',{}),{})).status,503);
 assert.equal((await service.handle(req('get_health',{},'https://evil.example'))).status,403);
 const r=await service.handle(new Request('https://tennis.example/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:2,method:'tools/list'})}));
 assert.equal((await r.json() as any).result.tools.length,7);
});
