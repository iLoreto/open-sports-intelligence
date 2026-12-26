import test from 'node:test';
import assert from 'node:assert/strict';
import { projectCsv, sourceUrl, seasonFor, snapshotMaxAgeMs, type Manifest, type ReadBucket } from '../../moneypuck-core/data.ts';
import { callInternalTool } from '../../moneypuck-mcp/index.ts';
import { moneyPuckComparison } from './moneypuck.ts';
import { handleMcp } from './mcp.ts';
import worker from './index.ts';

const header='team,situation,games_played,iceTime,xGoalsFor,xGoalsAgainst,highDangerShotsFor,highDangerShotsAgainst';
const codes=['ANA','BOS','BUF','CAR','CBJ','CGY','CHI','COL','DAL','DET','EDM','FLA','LAK','MIN','MTL','NJD','NSH','NYI','NYR','OTT','PHI','PIT','SEA','SJS','STL','TBL','TOR','UTA','VAN','VGK','WPG','WSH'];
const csv=[header,...codes.flatMap(team=>[`${team},all,20,72000,50,50,100,100`,`${team},5on5,20,36000,30,20,60,40`])].join('\n');
const allow={limit:async()=>({success:true})};
const rateBindings={SPORTS_CLIENT_RATE_LIMIT:allow,SPORTS_PROVIDER_RATE_LIMIT:allow,SPORTS_SERVICE_RATE_LIMIT:allow,SPORTS_HEAVY_RATE_LIMIT:allow};
const assets={fetch:async()=>new Response('unexpected asset')};
function fixture(options:{stale?:boolean;offline?:boolean;wrongSeason?:boolean;missingDanger?:boolean;duplicate?:boolean}={}){
 const current=new Date(),season=seasonFor(current)-(options.wrongSeason?1:0);
 const teams=projectCsv(csv,'teams');
 if(options.missingDanger)for(const row of teams){delete row.highDangerShotsFor;delete row.highDangerShotsAgainst;}
 if(options.duplicate)teams.push({...teams.find(r=>r.team==='BOS'&&r.situation==='5on5')!});
 const snapshot=JSON.stringify(teams);
 const manifest:Manifest={version:1,season,harvestedAt:new Date(current.getTime()-(options.stale?snapshotMaxAgeMs+60_000:60_000)).toISOString(),
  prefix:`snapshots/${season}/abc123`,...(options.offline?{origin:'offline-import' as const}:{}),
  datasets:{teams:{source:sourceUrl(season,'teams'),rows:teams.length,bytes:new TextEncoder().encode(snapshot).byteLength},
    skaters:{source:sourceUrl(season,'skaters'),rows:1,bytes:1},goalies:{source:sourceUrl(season,'goalies'),rows:1,bytes:1},lines:{source:sourceUrl(season,'lines'),rows:1,bytes:1}}};
 const bucket:ReadBucket={get:async key=>key==='current.json'?{text:async()=>JSON.stringify(manifest)}:key===manifest.prefix+'/teams.json'?{text:async()=>snapshot}:null};
 const calls:{name:string;args:Record<string,unknown>}[]=[];
 const env={...rateBindings,ASSETS:assets,MONEYPUCK_GATEWAY_ACCESS:'enabled',MONEYPUCK_MCP:{callTool:async(name:string,args:Record<string,unknown>)=>{
  calls.push({name,args});return callInternalTool(bucket,name,args);
 }}};
 return {env,calls,manifest};
}
const web=(env:Parameters<typeof worker.fetch>[1],left='BOS',right='NYR')=>worker.fetch(new Request(`https://sports.example/api/nhl/xg-comparison?left=${left}&right=${right}`),env);

test('shared MoneyPuck CSV projection computes five-on-five rates, rejects malformed and incomplete data',()=>{
 const rows=projectCsv(csv,'teams').filter(r=>r.situation==='5on5');
 const tbl=rows.find(r=>r.team==='TBL');
 assert.equal(rows.length,32);assert.equal(tbl?.xgShare,.6);assert.equal(tbl?.xgf60,3);assert.equal(tbl?.xga60,2);
 assert.throws(()=>projectCsv('team,situation\nTBL,5on5','teams'),/Missing/);
 assert.throws(()=>projectCsv([header,'TBL,5on5,1,3600,2,1,4,2'].join('\n'),'teams'),/Incomplete/);
 assert.equal(sourceUrl(2026,'teams'),'https://moneypuck.com/moneypuck/playerData/seasonSummary/2026/regular/teams.csv');
 assert.equal(seasonFor(new Date('2027-06-30T23:59:59Z')),2026);
 assert.equal(seasonFor(new Date('2027-07-01T00:00:00Z')),2027);
});

test('public NHL API and authenticated MCP compare the very same frozen snapshot, no direct provider fetch',async t=>{
 const blocked=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected provider fetch');});
 const {env,calls,manifest}=fixture();
 const api=await web(env,'TB','NYR');
 assert.equal(api.status,200);assert.equal(api.headers.get('Cache-Control'),'no-store');
 const body=await api.json() as any;
 const rpcRequest=new Request('https://sports.example/mcp',{method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'moneypuck_compare_teams',arguments:{left:'TB',right:'NYR'}}})});
 const rpc=await handleMcp(rpcRequest.clone(),fetch,env,true,'12345');
 assert.equal(rpc.status,200);
 const result=(await rpc.json() as any).result;assert.equal(result.isError,false);
 const mp=JSON.parse(result.content[0].text);
 assert.equal(body.harvestedAt,mp.harvestedAt);assert.equal(body.fetchedAt,manifest.harvestedAt);assert.equal(body.season,mp.season);
 assert.equal(body.stale,false);assert.equal(body.attribution,mp.attribution);
 for(const side of ['left','right']){
  const row=mp[side][0],projected=body[side];
  assert.equal(projected.abbreviation,row.team);assert.equal(projected.games,row.games_played);
  assert.equal(projected.xgShare,row.xgShare);assert.equal(projected.xgf60,row.xgf60);assert.equal(projected.xga60,row.xga60);
  assert.equal(projected.xgd60,row.xgf60-row.xga60);assert.equal(projected.highDangerFor,row.highDangerShotsFor);
  assert.equal(projected.highDangerAgainst,row.highDangerShotsAgainst);
 }
 assert.deepEqual(calls.map(c=>c.name),['compare_teams','compare_teams']);
 assert.equal(body.left.abbreviation,'TBL');
 assert.equal(Object.hasOwn(body,'datasets'),false);assert.equal(Object.hasOwn(body.left,'name'),false);
 assert.equal((await handleMcp(rpcRequest,fetch,env,false)).status,401);
 assert.equal(blocked.mock.callCount(),0);
});

test('portal does not trigger harvest or display stale/offline/wrong-season comparisons',async t=>{
 const blocked=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected upstream');});
 for(const options of [{stale:true},{offline:true},{wrongSeason:true}]){
  const {env,calls}=fixture(options);
  const response=await web(env);
  assert.equal(response.status,503);
  const body=await response.json() as any;
  assert.equal(body.code,'STALE_SNAPSHOT');assert.equal(body.stale,true);assert.equal(Object.hasOwn(body,'left'),false);
  assert.deepEqual(calls.map(c=>c.name),['compare_teams']);
 }
 assert.equal(blocked.mock.callCount(),0);
});

test('only the existing fixed comparison is public; disabled binding, same-team aliases and unknown teams fail closed',async t=>{
 const blocked=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected upstream');});
 const {env,calls}=fixture();
 assert.equal((await web({...env,MONEYPUCK_GATEWAY_ACCESS:'disabled'})).status,503);
 assert.equal((await web({...env,MONEYPUCK_MCP:undefined})).status,503);
 assert.equal((await web(env,'TB','TBL')).status,400);
 assert.equal((await web(env,'BOS','BOS')).status,400);
 assert.equal((await web(env,'BOS','bad!')).status,400);
 assert.equal(calls.length,0);
 const missing=await web(env,'BOS','ZZZ');assert.equal(missing.status,502);
 assert.equal((await missing.json() as any).code,'COMPARISON_UNAVAILABLE');
 assert.equal(calls.length,1);
 assert.equal(blocked.mock.callCount(),0);
});

test('missing optional high-danger counts remain null, ambiguous rows fail explicitly',async()=>{
 const missing=await web(fixture({missingDanger:true}).env);
 assert.equal(missing.status,200);
 const body=await missing.json() as any;
 assert.equal(body.left.highDangerFor,null);assert.equal(body.right.highDangerAgainst,null);
 const duplicate=await web(fixture({duplicate:true}).env);
 assert.equal(duplicate.status,502);
 assert.equal((await duplicate.json() as any).code,'INVALID_OR_UNAVAILABLE_RESPONSE');
});

test('malformed or oversized RPC results, future metadata or invalid row identities never become portal statistics',async()=>{
 const {env}=fixture();
 const good=JSON.parse(await env.MONEYPUCK_MCP.callTool('compare_teams',{left:'BOS',right:'NYR'}));
 const data=JSON.parse(good.content[0].text);
 for(const invalid of [
  'not JSON',JSON.stringify({content:[{text:'bad'}],isError:false}),JSON.stringify({isError:false,content:[{type:'text',text:'x'.repeat(512*1024)}]}),
  ...[{...data,harvestedAt:new Date(Date.now()+60_000).toISOString()},
      {...data,left:[{...data.left[0],team:'TBL'}]},
      {...data,right:[{...data.right[0],xgf60:null}]},
      {...data,origin:'offline-import'}].map(value=>JSON.stringify({isError:false,content:[{type:'text',text:JSON.stringify(value)}]}))
 ]){
  const res=await moneyPuckComparison('BOS','NYR',{...env,MONEYPUCK_MCP:{callTool:async()=>invalid}},null);
  assert.equal(res.status,502);
  assert.equal((await res.json() as any).code,'INVALID_OR_UNAVAILABLE_RESPONSE');
 }
});
