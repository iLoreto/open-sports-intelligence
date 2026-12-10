import test from 'node:test';
import assert from 'node:assert/strict';
import { harvest } from '../moneypuck-harvester/index.ts';
import { handleMcp, query } from '../moneypuck-mcp/index.ts';
import { parseCsv, projectCsv, seasonFor, manifestKey, type WriteBucket } from './data.ts';
const now=new Date('2026-12-08T12:00:00Z');
const teamNames=['BOS','NYR',...Array.from({length:30},(_,i)=>'X'+String.fromCharCode(65+Math.floor(i/26))+String.fromCharCode(65+i%26))];
const csvs={
 teams:['team,situation,games_played,iceTime,xGoalsFor,xGoalsAgainst',...teamNames.flatMap(t=>['5on5','5on4','4on5'].map(s=>[t,s,20,36000,30,20].join(',')))].join('\n'),
 skaters:['team,situation,name,playerId,I_F_xGoals',...Array.from({length:300},(_,i)=>'BOS,all,Player '+i+','+i+','+i)].join('\n'),
 goalies:['team,situation,name,playerId,goals,xGoals',...Array.from({length:30},(_,i)=>'NYR,all,Goalie '+i+','+i+',10,12')].join('\n')
};
function memoryBucket(){
 const data=new Map<string,string>();
 const bucket:WriteBucket={get:async key=>data.has(key)?{text:async()=>data.get(key)!}:null,put:async(key,value)=>{data.set(key,value);}};
 return {bucket,data};
}
function fixtureFetch(calls:string[]):typeof fetch {
 return async input=>{const url=String(input);calls.push(url);const kind=url.split('/').pop()?.replace('.csv','') as keyof typeof csvs;assert.ok(csvs[kind]);return new Response(csvs[kind]);};
}
test('CSV quoted fields and rollover',()=>{
 assert.deepEqual(parseCsv('a,b\r\n"Smith, Jr.","he said ""hi"""'),[['a','b'],['Smith, Jr.','he said "hi"']]);
 assert.equal(seasonFor(new Date('2027-01-01T00:00Z')),2026);
 assert.equal(seasonFor(new Date('2027-07-01T00:00Z')),2027);
 assert.throws(()=>projectCsv('team,situation\nBOS,5on5','teams'),/Missing/);
});
test('one harvest downloads exactly three files and commits all datasets',async()=>{
 const {bucket,data}=memoryBucket(),calls:string[]=[];
 const m=await harvest(bucket,fixtureFetch(calls),now);
 assert.equal(calls.length,3);
 assert.equal(m.season,2026);
 assert.equal(data.size,7);
 assert.equal(JSON.parse(data.get(manifestKey)!).prefix,m.prefix);
 assert.equal(m.datasets.skaters.rows,300);
});
test('failed harvest retains prior complete manifest',async()=>{
 const {bucket,data}=memoryBucket();await harvest(bucket,fixtureFetch([]),now);
 const before=data.get(manifestKey);
 await assert.rejects(harvest(bucket,async input=>String(input).endsWith('teams.csv')?new Response(csvs.teams):new Response('unavailable',{status:503}),now),/503/);
 assert.equal(data.get(manifestKey),before);
});
test('MCP reads R2 only, returns attribution and calculated metrics',async t=>{
 const {bucket}=memoryBucket();await harvest(bucket,fixtureFetch([]),now);
 const blocked=t.mock.method(globalThis,'fetch',async()=>{throw Error('No upstream calls');});
 const xg=await query(bucket,'get_expected_goals',{team:'BOS'},now.valueOf()) as any;
 assert.equal(xg.rows[0].xgShare,0.6);assert.equal(xg.rows[0].xgf60,3);
 assert.equal(xg.attribution,'Data: MoneyPuck.com');assert.equal(xg.stale,false);
 const goalie=await query(bucket,'get_goalie_stats',{team:'NYR',limit:1},now.valueOf()) as any;
 assert.equal(goalie.rows[0].goalsSavedAboveExpected,2);assert.equal(goalie.truncated,true);
 const stats=await query(bucket,'get_dataset_status',{},now.valueOf()+37*3600000) as any;assert.equal(stats.stale,true);
 assert.equal(blocked.mock.callCount(),0);
});
test('missing snapshot, unknown arguments and invalid limits fail explicitly',async()=>{
 const {bucket}=memoryBucket();
 await assert.rejects(query(bucket,'get_dataset_status',{}),/No successful harvest/);
 await assert.rejects(query(bucket,'get_team_stats',{team:'BOS',url:'https://example.org'}),/Invalid arguments/);
 await assert.rejects(query(bucket,'get_skater_stats',{team:'BOS',limit:100}),/Invalid limit/);
});
const req=(method:string,params:Record<string,unknown>={},origin?:string)=>new Request('https://mp.example/mcp',{method:'POST',headers:{'Content-Type':'application/json',...(origin?{Origin:origin}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
test('MCP disabled by default; enabled protocol lists only read-only tools',async()=>{
 const {bucket}=memoryBucket();
 assert.equal((await handleMcp(req('tools/list'),{DATASETS:bucket})).status,503);
 const env={DATASETS:bucket,PUBLIC_ACCESS:'enabled'};
 assert.equal((await handleMcp(req('tools/list',{},'https://foreign.example'),env)).status,403);
 const init=await handleMcp(req('initialize',{protocolVersion:'2025-11-25'}),env);
 assert.equal((await init.json() as any).result.protocolVersion,'2025-11-25');
 const listing=await handleMcp(req('tools/list'),env);
 const tools=(await listing.json() as any).result.tools;
 assert.equal(tools.length,7);assert.ok(tools.every((x:any)=>x.annotations.readOnlyHint));
 const response=await handleMcp(req('tools/call',{name:'get_dataset_status',arguments:{}}),env);
 assert.equal((await response.json() as any).result.isError,true);
});

test('release verifier checks all cached data and rejects corrupt or stale snapshots',async()=>{
 const {verifySnapshot}=await import('./verify-snapshot.ts');
 const {bucket,data}=memoryBucket();const m=await harvest(bucket,fixtureFetch([]),now);
 const verified=await verifySnapshot(bucket,now.valueOf());
 assert.equal(verified.toolsChecked.length,7);
 assert.equal(verified.counts.skaters,300);
 await assert.rejects(verifySnapshot(bucket,now.valueOf()+37*3600000),/stale/);
 const key=m.prefix+'/teams.json';
 const changed=JSON.parse(data.get(key)!);changed[0].xGoalsFor=999;
 data.set(key,JSON.stringify(changed));
 await assert.rejects(verifySnapshot(bucket,now.valueOf()),/Projected rows differ/);
});
