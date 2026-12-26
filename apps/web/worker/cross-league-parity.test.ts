import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './index.ts';
import { handleMcp } from './mcp.ts';
import { espnDeepDiveSports, espnTeamSports } from './matchup-analysis.ts';
import { observeRequest } from './diagnostics.ts';

const allow={limit:async()=>({success:true})};
const env={ASSETS:{fetch:async()=>new Response('asset')},DEEP_DIVE_ACCESS:'free',
 SPORTS_CLIENT_RATE_LIMIT:allow,SPORTS_PROVIDER_RATE_LIMIT:allow,SPORTS_HEAVY_RATE_LIMIT:allow,SPORTS_SERVICE_RATE_LIMIT:allow};
const leagues=['nba','nfl','nhl','mlb','wnba','ncaaf','ncaam','ncaav','epl','champions','seriea','laliga','bundesliga','ligue1','ligamx','mls'] as const;
test('parity matrix covers every advertised Deep Dive league',()=>{
 assert.deepEqual([...leagues].sort(),Object.keys(espnDeepDiveSports).sort());
});
for(const league of leagues) for(const partial of [false,true]) {
 test(league+' API/MCP parity '+(partial?'partial':'complete')+' history',async t=>{
  const competitors=[{team:{id:'2',displayName:'Alpha'},homeAway:'home',score:'3'},{team:{id:'9',displayName:'Beta'},homeAway:'away',score:'1'}];
  const events=Array.from({length:20},(_,i)=>({id:String(1000+i),date:new Date(Date.UTC(2025,0,25-i)).toISOString(),status:{type:{completed:true}},competitions:[{competitors}]}));
  const sport=espnDeepDiveSports[league];
  const calls:string[]=[];
  let failedSeason='2025';
  const fixture=async(input:RequestInfo|URL)=>{
   const url=new URL(String(input));calls.push(url.href);
   assert.ok(url.pathname.includes('/'+sport+'/'),url.pathname);
   if(url.pathname.endsWith('/summary'))return Response.json({header:{season:{year:2026},competitions:[{date:'2026-12-31T00:00:00Z',competitors}]},injuries:[]});
   if(url.pathname.endsWith('/schedule')){
    if(partial&&url.searchParams.get('season')===failedSeason&&url.pathname.includes('/teams/9/'))return new Response('unavailable',{status:403});
    return Response.json({events});
   }
   if(/\/teams\/(2|bos)$/.test(url.pathname))return Response.json({team:competitors[0].team});
   if(/\/teams\/(9|gs)$/.test(url.pathname))return Response.json({team:competitors[1].team});
   if(url.pathname.endsWith('/standings'))return Response.json({});
   if(url.pathname.endsWith('/rankings'))return Response.json({rankings:[]});
   if(url.pathname.endsWith('/injuries'))return Response.json({injuries:[]});
   throw Error('Unexpected fixture endpoint '+url.pathname);
  };
  t.mock.method(globalThis,'fetch',fixture);
  const compare=async(path:string,name:string,args:Record<string,unknown>,expectedSample:number)=>{
   const response=await worker.fetch(new Request('https://example.test'+path),env);
   assert.equal(response.status,200);
   const web=await response.json() as any;
   const rpc=new Request('https://example.test/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
   const reply=await observeRequest(rpc,req=>handleMcp(req,fixture,env,true,'12345'));
   const payload=(await reply.json() as any).result;
   assert.equal(payload.isError,false);
   const {fetchedAt:mt,...mr}=JSON.parse(payload.content[0].text);
   const {fetchedAt:wt,...wr}=web;
   assert.ok(Number.isFinite(Date.parse(mt))&&Number.isFinite(Date.parse(wt)));
   assert.deepEqual(mr,wr);
   assert.equal(web.source,'ESPN');
   assert.match(web.snapshotId,/^espn-normalized-v1:[a-f0-9]{64}$/);
   assert.equal(web.historyPartial,partial);
   assert.equal(web.teams[0].recent.length,expectedSample);
   if(name!=='analyze_matchup'){
    assert.match(web.reportFingerprint,/^[a-f0-9]{64}$/);
    assert.equal(web.modelVersion,'historical-lean-v1');
    assert.equal(web.assessment.probability,null);
   }
  };
  await compare('/api/games/deep-dive?league='+league+'&game=123','deep_dive_matchup',{league,eventId:'123'},10);
  if(Object.hasOwn(espnTeamSports,league))await compare('/api/games/analyze?league='+league+'&game=123','analyze_matchup',{league,eventId:'123'},5);
  failedSeason=String(new Date().getUTCFullYear());
  for(const sample of [5,10,20])await compare('/api/teams/deep-dive?league='+league+'&left=2&right='+(league==='nba'?'10':'9')+'&sample='+sample,'deep_dive_teams',{league,leftTeamId:'2',rightTeamId:'9',sample},sample);
  assert.ok(calls.length>0);
 });
}
