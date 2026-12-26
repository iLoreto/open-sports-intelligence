import test from 'node:test';
import assert from 'node:assert/strict';
import { harvest, harvestIfDue, attemptKey } from '../moneypuck-harvester/index.ts';
import { handleMcp, query } from '../moneypuck-mcp/index.ts';
import { parseCsv, projectCsv, seasonFor, manifestKey, type WriteBucket } from './data.ts';
const now=new Date('2026-12-08T12:00:00Z');
const teamNames=['BOS','NYR',...Array.from({length:30},(_,i)=>'X'+String.fromCharCode(65+Math.floor(i/26))+String.fromCharCode(65+i%26))];
const csvs={
 teams:['team,season,name,team,position,situation,games_played,iceTime,xGoalsFor,xGoalsAgainst',...teamNames.flatMap(t=>['5on5','5on4','4on5'].map(s=>[t,2026,t,t,'Team',s,20,36000,30,20].join(',')))].join('\n'),
 skaters:['team,situation,name,playerId,I_F_xGoals',...Array.from({length:300},(_,i)=>'BOS,all,Player '+i+','+i+','+i)].join('\n'),
 lines:['team,situation,name,lineId,position,season,games_played,icetime,xGoalsFor,xGoalsAgainst,corsiPercentage,fenwickPercentage',...teamNames.flatMap((team,i)=>[team+',5on5,Forward-Test-Three,'+(100+i)+',line,2026,20,3600,3,2,0.55,0.54',team+',5on5,Defense-Test,'+(200+i)+',pairing,2026,20,7200,4,5,0.48,0.49'])].join('\n'),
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
test('one harvest downloads exactly four files and commits all datasets',async()=>{
 const {bucket,data}=memoryBucket(),calls:string[]=[];
 const m=await harvest(bucket,fixtureFetch(calls),now);
 assert.equal(calls.length,4);
 assert.equal(m.season,2026);
 assert.equal(data.size,9);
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
 assert.equal(tools.length,10);assert.ok(tools.every((x:any)=>x.annotations.readOnlyHint));
 const response=await handleMcp(req('tools/call',{name:'get_dataset_status',arguments:{}}),env);
 assert.equal((await response.json() as any).result.isError,true);
});

test('release verifier checks all cached data and rejects corrupt or stale snapshots',async()=>{
 const {verifySnapshot}=await import('./verify-snapshot.ts');
 const {bucket,data}=memoryBucket();const m=await harvest(bucket,fixtureFetch([]),now);
 const verified=await verifySnapshot(bucket,now.valueOf());
 assert.equal(verified.toolsChecked.length,10);
 assert.equal(verified.counts.skaters,300);
 await assert.rejects(verifySnapshot(bucket,now.valueOf()+37*3600000),/stale/);
 const key=m.prefix+'/teams.json';
 const changed=JSON.parse(data.get(key)!);changed[0].xGoalsFor=999;
 data.set(key,JSON.stringify(changed));
 await assert.rejects(verifySnapshot(bucket,now.valueOf()),/Projected rows differ/);
});

test('initial seed immediately publishes complete data, repeated seed does not fetch',async()=>{
 const {seedInitial}=await import('../moneypuck-harvester/seed.ts');
 const {bucket,data}=memoryBucket(),calls:string[]=[];
 let checked=0;const check=async()=>{checked++;};
 const first=await seedInitial(bucket,check,fixtureFetch(calls),now);
 assert.equal(first.status,'initialized');assert.equal(calls.length,4);
 assert.ok(data.has(manifestKey));assert.ok(data.has(attemptKey));
 assert.equal((await seedInitial(bucket,check,fixtureFetch(calls),now)).status,'already-initialized');
 assert.equal(checked,1);assert.equal(calls.length,4);
 const {verifySnapshot}=await import('./verify-snapshot.ts');
 assert.equal((await verifySnapshot(bucket,now.valueOf())).toolsChecked.length,10);
 assert.equal(await harvestIfDue(bucket,fixtureFetch(calls),new Date(+now+12*3600000)),null);
 assert.equal(calls.length,4);
 assert.ok(await harvestIfDue(bucket,fixtureFetch(calls),new Date(+now+24*3600000)));
 assert.equal(calls.length,8);
});
test('failed seed preserves attempt budget and never publishes partial manifest',async()=>{
 const {seedInitial}=await import('../moneypuck-harvester/seed.ts');
 const {bucket,data}=memoryBucket();let calls=0;
 const bad:typeof fetch=async()=>{calls++;return new Response('down',{status:503});};
 await assert.rejects(seedInitial(bucket,async()=>{},bad,now),/503/);
 assert.equal(data.has(manifestKey),false);
 await assert.rejects(seedInitial(bucket,async()=>{},bad,new Date(+now+3600000)),/within 24 hours/);
 assert.equal(calls,1);
});
test('active harvester blocks first seed; invalid state and denied claims fail closed',async()=>{
 const {seedInitial}=await import('../moneypuck-harvester/seed.ts');
 const {bucket,data}=memoryBucket(),calls:string[]=[];
 await assert.rejects(seedInitial(bucket,async()=>{throw Error('Harvester already deployed');},fixtureFetch(calls),now),/already deployed/);
 assert.equal(await harvestIfDue(bucket,fixtureFetch(calls),now,async()=>false),null);
 data.set(attemptKey,'{"attemptedAt":"invalid"}');
 await assert.rejects(harvestIfDue(bucket,fixtureFetch(calls),now),/Invalid harvest attempt/);
 assert.equal(calls.length,0);
});
test('Cloudflare seed adapter distinguishes missing object, denied access and successful write',async()=>{
 const {cloudflareSeedAdapter}=await import('../moneypuck-harvester/seed.ts');
 const mock:typeof fetch=async(input,init)=>{
  const u=String(input);
  if(u.endsWith('/workers/scripts'))return Response.json({success:true,result:[]});
  if(init?.method==='PUT')return Response.json({success:true});
  if(u.endsWith('/current.json'))return Response.json({errors:[{code:10007}]},{status:404});
  return new Response('denied',{status:403});
 };
 const {bucket,assertNoHarvester}=cloudflareSeedAdapter('a'.repeat(32),'test-token',mock);
 assert.equal(await bucket.get('current.json'),null);
 await assert.rejects(bucket.get('last-attempt.json'),/403/);
 await bucket.put('current.json','{}');await assertNoHarvester();
});

test('line queries expose historical chemistry, sample size and exact IDs without provider requests',async t=>{
 const {bucket}=memoryBucket();await harvest(bucket,fixtureFetch([]),now);
 const blocked=t.mock.method(globalThis,'fetch',async()=>{throw Error('No upstream calls');});
 const forwards=await query(bucket,'get_forward_lines',{team:'BOS',minMinutes:30},+now) as any;
 assert.equal(forwards.rows[0].lineId,'100');assert.equal(forwards.rows[0].sharedMinutes,60);
 assert.equal(forwards.rows[0].xgShare,0.6);assert.equal(forwards.rows[0].xgf60,3);
 assert.equal(forwards.lineupConfirmed,false);
 const defense=await query(bucket,'get_defensive_pairings',{team:'NYR'},+now) as any;
 assert.equal(defense.rows[0].lineId,'201');assert.equal(defense.rows[0].sharedMinutes,120);
 const compare=await query(bucket,'compare_lines',{left:'BOS',right:'NYR',leftLineId:'100',rightLineId:'201'},+now) as any;
 assert.equal(compare.right.position,'pairing');
 assert.equal((await query(bucket,'get_forward_lines',{team:'BOS',minMinutes:100},+now) as any).totalRows,0);
 await assert.rejects(query(bucket,'compare_lines',{left:'BOS',right:'NYR',leftLineId:'999',rightLineId:'201'},+now),/not uniquely found/);
 assert.equal(blocked.mock.callCount(),0);
});
test('a failure on fourth dataset never publishes incomplete snapshot',async()=>{
 const {bucket,data}=memoryBucket();const calls:string[]=[];
 await assert.rejects(harvest(bucket,async input=>String(input).endsWith('lines.csv')?new Response('down',{status:503}):fixtureFetch(calls)(input),now),/503/);
 assert.equal(data.has(manifestKey),false);assert.equal(calls.length,3);
});

test('MoneyPuck duplicate team header is accepted only if both values agree',()=>{
 const projected=projectCsv(csvs.teams,'teams');
 assert.equal(projected[0].team,'BOS');
 assert.throws(()=>projectCsv(csvs.teams.replace('BOS,2026,BOS,BOS,','BOS,2026,BOS,NYR,'),'teams'),/Conflicting duplicate team/);
 const unrelated=csvs.teams.replace('team,season,name,team,position','team,season,name,name,position');
 assert.throws(()=>projectCsv(unrelated,'teams'),/Unexpected duplicate teams/);
 assert.throws(()=>projectCsv('team,team,situation\nBOS,BOS,all','skaters'),/Unexpected duplicate skaters/);
});

test('offline recovery preserves cooldown and stays stale until provider refresh',async t=>{
 const {recoverInitial}=await import('../moneypuck-harvester/seed.ts');
 const {verifySnapshot}=await import('./verify-snapshot.ts');
 const {bucket,data}=memoryBucket();
 const datasets={...csvs};
 for(const kind of ['skaters','goalies'] as const)datasets[kind]=csvs[kind].split('\n').map((row,i)=>row+','+(i?'2026':'season')).join('\n');
 for(const [kind,csv] of Object.entries(datasets))data.set(kind+'.csv',csv);
 data.set('moneypuck-recovery.json',''); // obsolete empty bundle must not block recovery
 const attempt=JSON.stringify({attemptedAt:now.toISOString()});
 data.set(attemptKey,attempt);
 const blocked=t.mock.method(globalThis,'fetch',async()=>{throw Error('No upstream calls');});
 await assert.rejects(recoverInitial(bucket,async()=>{throw Error('existing worker');},now),/existing worker/);
 const {manifest}=await recoverInitial(bucket,async()=>{},now);
 assert.equal(manifest.origin,'offline-import');assert.equal(data.get(attemptKey),attempt);
 assert.equal((await query(bucket,'get_dataset_status',{},+now)).stale,true);
 assert.equal((await verifySnapshot(bucket,+now,true)).toolsChecked.length,10);
 await assert.rejects(verifySnapshot(bucket,+now),/stale/);
 assert.equal(await harvestIfDue(bucket,fixtureFetch([]),new Date(+now+3600000)),null);
 assert.equal((await recoverInitial(bucket,async()=>{throw Error('should not run');},now)).status,'already-recovered');
 assert.equal(blocked.mock.callCount(),0);
 const calls:string[]=[];
 const refreshed=await harvestIfDue(bucket,fixtureFetch(calls),new Date(+now+24*3600000));
 assert.ok(refreshed);assert.equal(refreshed.origin,undefined);assert.equal(calls.length,4);
 assert.equal((await query(bucket,'get_dataset_status',{},+now+24*3600000)).stale,false);
 await assert.rejects(recoverInitial(bucket,async()=>{},new Date(+now+24*3600000)),/Refusing to replace/);
});
test('offline recovery rejects absent or wrong-season staging without publishing',async()=>{
 const {recoverInitial}=await import('../moneypuck-harvester/seed.ts');
 const {bucket,data}=memoryBucket();
 await assert.rejects(recoverInitial(bucket,async()=>{},now),/Missing recovery object: teams.csv/);
 data.set('teams.csv',csvs.teams.replaceAll('2026','2025'));
 await assert.rejects(recoverInitial(bucket,async()=>{},now),/season mismatch/);
 assert.equal(data.has(manifestKey),false);
});
test('direct recovery rejects empty or missing fourth CSV before writing any snapshot',async()=>{
 const {recoverInitial}=await import('../moneypuck-harvester/seed.ts');
 const {bucket,data}=memoryBucket();
 const datasets={...csvs};
 for(const kind of ['skaters','goalies'] as const)datasets[kind]=csvs[kind].split('\n').map((row,i)=>row+','+(i?'2026':'season')).join('\n');
 for(const [kind,csv] of Object.entries(datasets))data.set(kind+'.csv',csv);
 data.set('lines.csv','');
 const attempt=JSON.stringify({attemptedAt:now.toISOString()});
 data.set(attemptKey,attempt);
 const blocked=async()=>{};
 await assert.rejects(recoverInitial(bucket,blocked,now),/Empty recovery object: lines.csv/);
 assert.equal([...data.keys()].some(key=>key.startsWith('snapshots/')),false);
 assert.equal(data.has(manifestKey),false);
 data.delete('lines.csv');
 await assert.rejects(recoverInitial(bucket,blocked,now),/Missing recovery object: lines.csv/);
 assert.equal(data.get(attemptKey),attempt);
 assert.equal([...data.keys()].some(key=>key.startsWith('snapshots/')),false);
});

test('offline recovery repairs missing, empty and malformed attempt markers without provider calls',async t=>{
 const {recoverInitial}=await import('../moneypuck-harvester/seed.ts');
 const blocked=t.mock.method(globalThis,'fetch',async()=>{throw Error('No upstream calls');});
 for(const prior of [undefined,'','not JSON','{"attemptedAt":"invalid"}']){
  const {bucket,data}=memoryBucket();
  const datasets={...csvs};
  for(const kind of ['skaters','goalies'] as const)datasets[kind]=csvs[kind].split('\n').map((row,i)=>row+','+(i?'2026':'season')).join('\n');
  for(const [kind,csv] of Object.entries(datasets))data.set(kind+'.csv',csv);
  if(prior!==undefined)data.set(attemptKey,prior);
  await recoverInitial(bucket,async()=>{},now);
  assert.equal(JSON.parse(data.get(attemptKey)!).attemptedAt,now.toISOString());
  assert.equal(await harvestIfDue(bucket,fixtureFetch([]),new Date(+now+3600000)),null);
  assert.equal((await query(bucket,'get_dataset_status',{},+now)).stale,true);
 }
 assert.equal(blocked.mock.callCount(),0);
});
test('offline recovery fails closed if repaired cooldown is not persisted',async()=>{
 const {recoverInitial}=await import('../moneypuck-harvester/seed.ts');
 const {bucket,data}=memoryBucket();
 const datasets={...csvs};
 for(const kind of ['skaters','goalies'] as const)datasets[kind]=csvs[kind].split('\n').map((row,i)=>row+','+(i?'2026':'season')).join('\n');
 for(const [kind,csv] of Object.entries(datasets))data.set(kind+'.csv',csv);
 const faulty:WriteBucket={get:bucket.get,put:async(key,value)=>{if(key!==attemptKey)await bucket.put(key,value);}};
 await assert.rejects(recoverInitial(faulty,async()=>{},now),/cooldown marker write verification failed/);
 assert.equal(data.has(manifestKey),false);
 assert.equal([...data.keys()].some(key=>key.startsWith('snapshots/')),false);
});

test('Sports Radar private MoneyPuck gateway lists and routes only authorized read-only tools',async t=>{
 const {handleMcp:gateway}=await import('../web/worker/mcp.ts');
 const {callInternalTool}=await import('../moneypuck-mcp/index.ts');
 const {bucket}=memoryBucket();
 // Fresh fixture at current runtime date, not a production data assertion.
 await harvest(bucket,fixtureFetch([]),new Date());
 const routed:string[]=[];
 // A synthetic identity represents the SDK-validated OAuth context; request
 // headers are intentionally forged and must not grant access. Stub only the
 // infrastructure bindings, not the gateway or the real internal provider RPC.
 const allow={limit:async()=>({success:true})};
 const env={MONEYPUCK_GATEWAY_ACCESS:'enabled',
  SPORTS_CLIENT_RATE_LIMIT:allow,SPORTS_PROVIDER_RATE_LIMIT:allow,SPORTS_HEAVY_RATE_LIMIT:allow,SPORTS_SERVICE_RATE_LIMIT:allow,
  MONEYPUCK_MCP:{callTool:async(name:string,args:Record<string,unknown>)=>{routed.push(name);return callInternalTool(bucket,name,args);}}};
 const blocked=t.mock.method(globalThis,'fetch',async()=>{throw Error('No upstream calls');});
 const invoke=async(method:string,params:Record<string,unknown>={},grant=false,e:import('../web/worker/mcp.ts').MoneyPuckGateway=env)=>{
  const request=new Request('https://radar.example/mcp',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer forged-client-token','X-Owner-Id':'6209829'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  return (await (await gateway(request,fetch,e,grant,grant?'12345':undefined)).json()) as any;
 };
 assert.ok((await invoke('tools/list')).error);
 const disabled=(await invoke('tools/list',{},true,{...env,MONEYPUCK_GATEWAY_ACCESS:'disabled'})).result.tools;
 const unbound=(await invoke('tools/list',{},true,{...env,MONEYPUCK_MCP:undefined})).result.tools;
 const names=(tools:any[])=>tools.map(x=>x.name).sort();
 const all=(await invoke('tools/list',{},true)).result.tools;
 const privateTools=all.filter((x:any)=>x.name.startsWith('moneypuck_'));
 const baseTools=all.filter((x:any)=>!x.name.startsWith('moneypuck_'));
 const {tools:providerTools}=await import('../moneypuck-mcp/index.ts');
 assert.deepEqual(names(privateTools),providerTools.map(x=>'moneypuck_'+x.name).sort());
 assert.equal(privateTools.length,10);
 assert.deepEqual(names(disabled),names(baseTools));
 assert.deepEqual(names(unbound),names(baseTools));
 assert.ok(disabled.every((x:any)=>!x.name.startsWith('moneypuck_')));
 assert.equal(new Set(names(all)).size,all.length);
 assert.ok(privateTools.every((x:any)=>x.annotations.readOnlyHint===true&&x.annotations.destructiveHint===false));
 // UFCStats auto-profile lookup may populate a private cache. It is not
 // part of the MoneyPuck read-only guarantee. Preserve that separate policy.
 const args={name:'moneypuck_get_expected_goals',arguments:{team:'BOS'}};
 assert.ok((await invoke('tools/call',args)).error);
 assert.ok((await invoke('tools/call',{...args,name:'moneypuck_not_a_tool'},true)).error);
 assert.equal((await invoke('tools/call',{...args,arguments:{team:'BOS',url:'https://example.com'}},true)).result.isError,true);
 assert.equal(routed.length,0);
 const throttled=await invoke('tools/call',args,true,{...env,SPORTS_PROVIDER_RATE_LIMIT:{limit:async()=>({success:false})}});
 assert.equal(throttled.result.isError,true);
 assert.equal(JSON.parse(throttled.result.content[0].text).code,'RATE_LIMITED');
 assert.equal(JSON.parse(throttled.result.content[0].text).retryAfterSeconds,60);
 assert.equal(routed.length,0);
 const response=await invoke('tools/call',args,true);
 assert.equal(response.result.isError,false);
 const data=JSON.parse(response.result.content[0].text);
 assert.equal(data.attribution,'Data: MoneyPuck.com');assert.equal(data.rows[0].xgShare,0.6);
 assert.equal(data.stale,false);assert.deepEqual(routed,['get_expected_goals']);
 const status=await invoke('tools/call',{name:'moneypuck_get_dataset_status'},true);
 assert.equal(status.result.isError,false);
 const failure=await invoke('tools/call',args,true,{...env,MONEYPUCK_MCP:{callTool:async()=>{throw Error('binding unavailable');}}});
 assert.equal(failure.result.isError,true);
 assert.equal(blocked.mock.callCount(),0);
 assert.equal((await handleMcp(req('tools/list'),{DATASETS:bucket,PUBLIC_ACCESS:'disabled'})).status,503);
});
test('private provider RPC allows stale status but rejects stale analytics',async()=>{
 const {callInternalTool}=await import('../moneypuck-mcp/index.ts');
 const {bucket}=memoryBucket();await harvest(bucket,fixtureFetch([]),new Date(),'offline-import');
 const status=JSON.parse(await callInternalTool(bucket,'get_dataset_status',{}));
 assert.equal(status.isError,false);assert.equal(JSON.parse(status.content[0].text).stale,true);
 const xg=JSON.parse(await callInternalTool(bucket,'get_expected_goals',{team:'BOS'}));
 assert.equal(xg.isError,true);assert.equal(JSON.parse(xg.content[0].text).stale,true);
 assert.equal(JSON.parse(await callInternalTool(bucket,'not_a_tool',{})).isError,true);
});

test('manual refresh refuses active cron and cooldown, then publishes exactly four provider datasets',async()=>{
 const {refreshExisting}=await import('../moneypuck-harvester/seed.ts');
 const {verifySnapshot}=await import('./verify-snapshot.ts');
 const {bucket,data}=memoryBucket();
 await harvest(bucket,fixtureFetch([]),now,'offline-import');
 data.set(attemptKey,JSON.stringify({attemptedAt:now.toISOString()}));
 const before=data.get(manifestKey),calls:string[]=[];
 const eligible=new Date(+now+24*3600000);
 await assert.rejects(refreshExisting(bucket,async()=>{throw Error('cron active');},fixtureFetch(calls),eligible),/cron active/);
 await assert.rejects(refreshExisting(bucket,async()=>{},fixtureFetch(calls),new Date(+now+3600000)),/cooldown active/);
 assert.equal(calls.length,0);assert.equal(data.get(manifestKey),before);
 const result=await refreshExisting(bucket,async()=>{},fixtureFetch(calls),eligible);
 assert.equal(result.status,'refreshed');assert.equal(result.manifest.origin,undefined);
 assert.equal(calls.length,4);assert.notEqual(data.get(manifestKey),before);
 assert.equal((await verifySnapshot(bucket,+eligible)).toolsChecked.length,10);
 await assert.rejects(refreshExisting(bucket,async()=>{},fixtureFetch(calls),eligible),/cooldown active/);
 assert.equal(calls.length,4);
});
test('manual refresh retains last good snapshot on failed provider response and records attempt',async()=>{
 const {refreshExisting}=await import('../moneypuck-harvester/seed.ts');
 const {bucket,data}=memoryBucket();
 await harvest(bucket,fixtureFetch([]),now,'offline-import');
 const before=data.get(manifestKey),eligible=new Date(+now+24*3600000);
 const calls:string[]=[];
 await assert.rejects(refreshExisting(bucket,async()=>{},async input=>{
  if(String(input).endsWith('lines.csv'))return new Response('unavailable',{status:503});
  return fixtureFetch(calls)(input);
 },eligible),/503/);
 assert.equal(data.get(manifestKey),before);
 assert.equal(JSON.parse(data.get(attemptKey)!).attemptedAt,eligible.toISOString());
 await assert.rejects(refreshExisting(bucket,async()=>{},fixtureFetch(calls),eligible),/cooldown active/);
 assert.equal(calls.length,3);
});
test('manual refresh preflight accepts only a verified empty deployed cron inventory',async()=>{
 const {cloudflareSeedAdapter}=await import('../moneypuck-harvester/seed.ts');
 for(const [response,expected] of [
  [()=>Response.json({success:true,result:[]}),null],
  [()=>Response.json({success:true,result:{schedules:[]}}),null],
  [()=>Response.json({success:true,result:{schedules:[{cron:'0 12 * * *'}]}}),/Pause all/],
  [()=>Response.json({success:true,result:[],result_info:{cursor:'next'}}),/incomplete/],
  [()=>Response.json({success:false,result:[]}),/incomplete/],
  [()=>Response.json({success:true,result:{}}),/incomplete/],
  [()=>new Response('denied',{status:403}),/403/]
 ] as const){
  const {assertCronPaused}=cloudflareSeedAdapter('a'.repeat(32),'test-token',async(input,init)=>{
   assert.ok(String(input).endsWith('/workers/scripts/moneypuck-harvester/schedules'));
   assert.equal(init?.method,undefined);
   return response();
  });
  if(expected)await assert.rejects(assertCronPaused(),expected);else await assertCronPaused();
 }
});

test('read-only diagnosis reports existing cron, stale offline snapshot, and scheduler claims without writes',async t=>{
 const {diagnoseHarvest}=await import('../moneypuck-harvester/seed.ts');
 const {bucket,data}=memoryBucket();
 await harvest(bucket,fixtureFetch([]),now,'offline-import');
 const check=new Date(+now+3*86400000),attempt=new Date(+now+2*86400000);
 data.set(attemptKey,JSON.stringify({attemptedAt:attempt.toISOString()}));
 data.set('attempts/'+attempt.toISOString().slice(0,10),attempt.toISOString());
 const before=[...data];
 const blocked=t.mock.method(globalThis,'fetch',async()=>{throw Error('No provider calls');});
 const status=await diagnoseHarvest(bucket,async()=>['0 12 * * *'],check);
 assert.deepEqual(status.schedules,['0 12 * * *']);
 assert.equal(status.snapshot.stale,true);
 assert.equal(status.lastAttempt.state,'valid');
 assert.equal(status.lastAttempt.cooldownActive,false);
 assert.equal(status.lastAttempt.publishedProviderSnapshot,false);
 assert.equal(status.schedulerClaims[0].state,'missing');
 assert.equal(status.schedulerClaims[1].state,'present');
 assert.equal(status.schedulerClaims[1].claimedAt,attempt.toISOString());
 assert.deepEqual([...data],before);
 assert.equal(blocked.mock.callCount(),0);
});
test('diagnosis distinguishes missing, malformed and future attempt markers from a valid publication',async()=>{
 const {diagnoseHarvest}=await import('../moneypuck-harvester/seed.ts');
 const {bucket,data}=memoryBucket();await harvest(bucket,fixtureFetch([]),now);
 for(const [value,state] of [[undefined,'missing'],['not JSON','invalid'],['{"attemptedAt":"2999-01-01T00:00:00Z"}','invalid'],[JSON.stringify({attemptedAt:now.toISOString()}),'valid']] as const){
  if(value===undefined)data.delete(attemptKey);else data.set(attemptKey,value);
  const result=await diagnoseHarvest(bucket,async()=>[],now);
  assert.equal(result.lastAttempt.state,state);
  assert.equal(result.lastAttempt.publishedProviderSnapshot,state==='valid'?true:null);
  assert.equal(result.lastAttempt.cooldownActive,state==='valid'?true:null);
 }
});
test('diagnostics propagate denied reads and reject malformed schedule inventory',async()=>{
 const {diagnoseHarvest,cloudflareSeedAdapter}=await import('../moneypuck-harvester/seed.ts');
 const {bucket}=memoryBucket();await harvest(bucket,fixtureFetch([]),now);
 await assert.rejects(diagnoseHarvest({get:async key=>{if(key===attemptKey)throw Error('R2 HTTP 403');return bucket.get(key);}},async()=>[],now),/403/);
 const adapter=cloudflareSeedAdapter('a'.repeat(32),'fixture',async()=>Response.json({success:true,result:{schedules:[{unexpected:'value'}]}}));
 await assert.rejects(adapter.readCronSchedules(),/schedule schema/);
 await assert.rejects(diagnoseHarvest(bucket,async()=>{throw Error('Cron HTTP 403');},now),/403/);
});

test('harvest checkpoints capture failing provider stage, preserve snapshot and block retry',async()=>{
 const {checkpointKey}=await import('../moneypuck-harvester/index.ts');
 const {diagnoseHarvest}=await import('../moneypuck-harvester/seed.ts');
 const {bucket,data}=memoryBucket();
 await harvest(bucket,fixtureFetch([]),now,'offline-import');
 const before=data.get(manifestKey),eligible=new Date(+now+86400000),calls:string[]=[];
 await assert.rejects(harvestIfDue(bucket,async input=>{
  calls.push(String(input));return String(input).endsWith('skaters.csv')?new Response('PRIVATE BODY',{status:403}):new Response(csvs.teams);
 },eligible),/403/);
 const status=JSON.parse(data.get(checkpointKey)!);
 assert.deepEqual(status,{version:1,attemptedAt:eligible.toISOString(),state:'failed',phase:'fetch',dataset:'skaters',errorCode:'provider_http',httpStatus:403});
 assert.equal(data.get(manifestKey),before);
 assert.equal(await harvestIfDue(bucket,fixtureFetch(calls),new Date(+eligible+1000)),null);
 assert.equal(calls.length,2);
 const diagnostic=await diagnoseHarvest(bucket,async()=>['0 12 * * *'],eligible);
 assert.deepEqual(diagnostic.checkpoint,status);
 assert.doesNotMatch(JSON.stringify(diagnostic),/PRIVATE BODY/);
});
test('provider transport failure categories are precise, bounded and never follow redirects or retry',async t=>{
 const {checkpointKey}=await import('../moneypuck-harvester/index.ts');
 const {diagnoseHarvest}=await import('../moneypuck-harvester/seed.ts');
 const log=t.mock.method(console,'error',()=>{});
 const cases=[
  {code:'provider_redirect',status:302,fetch:async()=>new Response(null,{status:302,headers:{Location:'https://private.example/SECRET'}})},
  {code:'provider_fetch',fetch:async()=>{throw new TypeError('SECRET network details');}},
  {code:'timeout',fetch:async()=>{throw new DOMException('SECRET timeout details','TimeoutError');}},
  {code:'provider_body_missing',fetch:async()=>new Response(null,{status:200})},
  {code:'provider_stream',fetch:async()=>new Response(new ReadableStream({start(controller){controller.error(new Error('SECRET stream details'));}}))},
  {code:'timeout',fetch:async()=>new Response(new ReadableStream({start(controller){controller.error(new DOMException('SECRET stream timeout','TimeoutError'));}}))}
 ] as const;
 for(const scenario of cases){
  const {bucket,data}=memoryBucket();
  await harvest(bucket,fixtureFetch([]),now,'offline-import');
  const before=data.get(manifestKey),eligible=new Date(+now+86400000);
  let calls=0;
  const fetcher:typeof fetch=async(input,init)=>{
   calls++;assert.ok(String(input).endsWith('/teams.csv'));
   assert.equal(init?.redirect,'manual');assert.ok(init?.signal);
   return scenario.fetch();
  };
  await assert.rejects(harvestIfDue(bucket,fetcher,eligible),error=>{
   assert.ok(error instanceof Error);assert.ok(error.message.includes(scenario.code));assert.doesNotMatch(error.message,/SECRET/);return true;
  });
  assert.equal(calls,1);assert.equal(data.get(manifestKey),before);
  assert.equal(await harvestIfDue(bucket,fetcher,new Date(+eligible+1000)),null);assert.equal(calls,1);
  const status=JSON.parse(data.get(checkpointKey)!);
  assert.deepEqual(status,{version:1,attemptedAt:eligible.toISOString(),state:'failed',phase:'fetch',dataset:'teams',errorCode:scenario.code,...('status' in scenario?{httpStatus:scenario.status}:{})});
  const diagnostics=await diagnoseHarvest(bucket,async()=>['0 12 * * *'],eligible);
  assert.deepEqual(diagnostics.checkpoint,status);
  assert.doesNotMatch(JSON.stringify(diagnostics),/SECRET/);
 }
 assert.equal(log.mock.callCount(),cases.length);
 assert.doesNotMatch(JSON.stringify(log.mock.calls.map(call=>call.arguments)),/SECRET/);
});
test('read-only diagnostics keep legacy transport error markers and reject invalid redirect status',async()=>{
 const {checkpointKey}=await import('../moneypuck-harvester/index.ts');
 const {diagnoseHarvest}=await import('../moneypuck-harvester/seed.ts');
 const {bucket,data}=memoryBucket();await harvest(bucket,fixtureFetch([]),now,'offline-import');
 data.set(attemptKey,JSON.stringify({attemptedAt:now.toISOString()}));
 const checkpoint={version:1,attemptedAt:now.toISOString(),state:'failed',phase:'fetch',dataset:'teams'};
 data.set(checkpointKey,JSON.stringify({...checkpoint,errorCode:'provider_fetch_or_stream'}));
 assert.deepEqual((await diagnoseHarvest(bucket,async()=>[],now)).checkpoint,{...checkpoint,errorCode:'provider_fetch_or_stream'});
 data.set(checkpointKey,JSON.stringify({...checkpoint,errorCode:'provider_redirect',httpStatus:200}));
 assert.equal((await diagnoseHarvest(bucket,async()=>[],now)).checkpoint.state,'invalid');
});
test('harvest records validation, R2 write and publication outcomes without retry',async()=>{
 const {checkpointKey}=await import('../moneypuck-harvester/index.ts');
 for(const mode of ['validation','write','publish','success'] as const){
  const {bucket,data}=memoryBucket();
  await harvest(bucket,fixtureFetch([]),now,'offline-import');
  const before=data.get(manifestKey),eligible=new Date(+now+86400000);
  const target:WriteBucket={get:bucket.get,put:async(key,value)=>{
   if((mode==='write'&&key.endsWith('/teams.json'))||(mode==='publish'&&key===manifestKey))throw Error('fixture storage error');
   await bucket.put(key,value);
  }};
  const fetcher:typeof fetch=mode==='validation'?async()=>new Response('invalid,header\n1,2'):fixtureFetch([]);
  if(mode==='success')assert.ok(await harvestIfDue(target,fetcher,eligible));
  else await assert.rejects(harvestIfDue(target,fetcher,eligible));
  const status=JSON.parse(data.get(checkpointKey)!);
  if(mode==='success'){assert.equal(status.state,'published');assert.equal(status.phase,'published');assert.notEqual(data.get(manifestKey),before);}
  else{
   assert.equal(status.state,'failed');assert.equal(data.get(manifestKey),before);
   assert.equal(status.phase,mode==='validation'?'validate':mode==='write'?'write-json':'publish');
   assert.equal(status.errorCode,mode==='validation'?'csv_validation':'storage_write');
   assert.equal(status.dataset,mode==='publish'?null:'teams');
  }
 }
});
test('checkpoint writes are best effort and cannot block valid publication',async t=>{
 const {checkpointKey}=await import('../moneypuck-harvester/index.ts');
 const {bucket,data}=memoryBucket();
 t.mock.method(console,'warn',()=>{});
 const target:WriteBucket={get:bucket.get,put:async(key,value)=>{if(key===checkpointKey)throw Error('checkpoint unavailable');return bucket.put(key,value);}};
 assert.ok(await harvestIfDue(target,fixtureFetch([]),now));
 assert.ok(data.has(manifestKey));assert.ok(data.has(attemptKey));assert.equal(data.has(checkpointKey),false);
});
test('diagnostics do not attribute old or malformed checkpoints to latest attempt',async()=>{
 const {checkpointKey}=await import('../moneypuck-harvester/index.ts');
 const {diagnoseHarvest}=await import('../moneypuck-harvester/seed.ts');
 const {bucket,data}=memoryBucket();await harvest(bucket,fixtureFetch([]),now,'offline-import');
 const eligible=new Date(+now+86400000);
 data.set(attemptKey,JSON.stringify({attemptedAt:eligible.toISOString()}));
 const checkpoint={version:1,attemptedAt:now.toISOString(),state:'running',phase:'validate',dataset:'skaters'};
 data.set(checkpointKey,JSON.stringify(checkpoint));
 assert.equal((await diagnoseHarvest(bucket,async()=>[],eligible)).checkpoint.state,'older-attempt');
 data.set(checkpointKey,JSON.stringify({...checkpoint,attemptedAt:eligible.toISOString(),dataset:'unknown'}));
 assert.equal((await diagnoseHarvest(bucket,async()=>[],eligible)).checkpoint.state,'invalid');
 data.set(checkpointKey,JSON.stringify({...checkpoint,attemptedAt:eligible.toISOString(),untrusted:'SECRET'}));
 const result=await diagnoseHarvest(bucket,async()=>[],eligible);
 assert.equal(result.checkpoint.state,'running');assert.doesNotMatch(JSON.stringify(result),/SECRET/);
});
