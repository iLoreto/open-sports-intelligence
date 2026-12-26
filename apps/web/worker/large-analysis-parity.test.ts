import test from 'node:test';
import assert from 'node:assert/strict';
import worker from './index.ts';
import {handleMcp} from './mcp.ts';
import {getTeamDeepDive} from './deep-dive.ts';
import {observeRequest} from './diagnostics.ts';
import {espnDeepDiveSports} from './matchup-analysis.ts';

const fixedNow='2026-12-26T21:00:00Z';
const allow={limit:async()=>({success:true})};
const env={ASSETS:{fetch:async()=>new Response('asset')},DEEP_DIVE_ACCESS:'free',SPORTS_CLIENT_RATE_LIMIT:allow,
 SPORTS_PROVIDER_RATE_LIMIT:allow,SPORTS_HEAVY_RATE_LIMIT:allow,SPORTS_SERVICE_RATE_LIMIT:allow};

// Deliberately oversized-looking (but within the adapter byte ceiling) season
// payloads, realistic MLB/college schedule lengths, duplicate IDs across both
// team schedules, conflicting later copies, timestamp ties and older H2H.
// All data is synthetic; this does not reproduce a Cloudflare CPU limit.
function fixture(league:'mlb'|'ncaam',partial=false){
 const [left,right]=league==='mlb'?['19','10']:['150','153'];
 const ids=[left,right], names=['Alpha','Beta'];
 const team=(id:string,name:string)=>({id,displayName:name});
 const gamesPerSeason=league==='mlb'?162:40;
 const ignored={links:Array.from({length:8},(_,i)=>({href:'https://example.invalid/'+i,rel:['site','desktop'],text:'Unused',language:'en-US'})),
  statistics:Array.from({length:12},(_,i)=>({name:'ignored'+i,value:i,displayValue:String(i)}))};
 const payloads=new Map<string,Uint8Array>();
 const encode=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value));
 const sport=espnDeepDiveSports[league];
 let eventsCount=0;
 for(const year of [2027,2026,2025])for(const side of [0,1]){
  const events=Array.from({length:gamesPerSeason},(_,i)=>{
   const h2h=i===gamesPerSeason-3||i===gamesPerSeason-4;
   const date=new Date(Date.UTC(year,11,24-Math.floor(i/2))).toISOString();
   const rivals=[team(ids[side],names[side]),h2h?team(ids[1-side],names[1-side]):team(String(3000+i),'Opponent '+i)];
   const competitors=(h2h&&side===1?rivals.reverse():rivals).map((t,j)=>({team:t,score:String((league==='mlb'?3:70)+j+i%7+(h2h&&side===1?2:0)),homeAway:j===0?'home':'away',...ignored}));
   return {id:String(year*100000+(h2h?9000+ i:side*1000+i+1)),date,status:{type:{completed:true}},competitions:[{competitors,...ignored}],...ignored};
  });
  // This later invalid duplicate must not replace an earlier completed one.
  events.push({...events[0],status:{type:{completed:false}}});
  eventsCount+=events.length;
  payloads.set(ids[side]+'/'+year,encode({events}));
 }
 const entries=Array.from({length:league==='ncaam'?360:30},(_,i)=>({team:team(String(4000+i),'Unselected '+i),stats:[],...ignored}));
 entries.push(...ids.map((id,i)=>({team:team(id,names[i]),stats:[{name:'wins',displayValue:'10'},{name:'losses',displayValue:'5'}],...ignored})));
 const standings=encode({children:[{name:'Conference',standings:{entries}}]});
 const injuries=encode({injuries:ids.map(id=>({id,injuries:[{athlete:{displayName:'Example Player '+id},status:'Out',date:'2026-12-20T12:00Z',details:{type:'Knee'},...ignored}]}))});
 const profiles=ids.map((id,i)=>encode({team:team(id,names[i])}));
 const polls=encode({rankings:[{name:'AP Top 25',ranks:ids.map((id,i)=>({team:team(id,names[i]),current:i+1}))}]});
 const calls:string[]=[];
 const stream=(bytes:Uint8Array)=>new Response(new ReadableStream<Uint8Array>({start(c){for(let i=0;i<bytes.length;i+=16384)c.enqueue(bytes.subarray(i,i+16384));c.close();}}));
 const fetcher:typeof fetch=async input=>{
  const u=new URL(String(input));calls.push(u.href);assert.ok(u.pathname.includes('/'+sport+'/'));
  const match=u.pathname.match(/\/teams\/(\d+)\/schedule$/);
  if(match){const key=match[1]+'/'+u.searchParams.get('season');if(partial&&key===right+'/2025')return new Response('unavailable',{status:503});return stream(payloads.get(key)!);}
  if(u.pathname.endsWith('/standings'))return stream(standings);
  if(u.pathname.endsWith('/injuries'))return stream(injuries);
  if(u.pathname.endsWith('/rankings'))return stream(polls);
  const profile=u.pathname.match(/\/teams\/(\d+)$/);if(profile)return stream(profiles[ids.indexOf(profile[1])]);
  throw Error('Unexpected provider route '+u.pathname);
 };
 return {ids,fetcher,calls,eventsCount,bytes:[...payloads.values()].reduce((n,b)=>n+b.length,0)+standings.length+injuries.length};
}

// Frozen from pre-change main with the same request/provider bytes and clock.
const expected={mlb:{snapshotId:'espn-normalized-v1:64775b3a83f5772aae9ca8f6054a2947ed21bab586275e9c53bcd97959b74415',reportFingerprint:'61f72de985b07380d8852eef66c67054a73648d032341e47b6470e792d0e8bd8'},
 ncaam:{snapshotId:'espn-normalized-v1:662fd78712126ddfe85a6338a164de679bcf87678d8ac1a25c4cb8f57dd40bd5',reportFingerprint:'a87bf9711e8a0a789b3da9af30d6e08564c256406cb6ba2525678cf696b0dad1'}};

for(const league of ['mlb','ncaam'] as const)test(league+' large schedules preserve main snapshot, full sample and API/MCP report',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date(fixedNow)});
 const f=fixture(league);
 assert.ok(f.bytes>1_000_000,'exercise megabyte-scale input, not just a tiny fixture');
 const parse=Date.parse;let parsed=0;
 t.mock.method(Date,'parse',(value:string)=>{parsed++;return parse(value);});
 const report=await getTeamDeepDive(league,f.ids[0],f.ids[1],5,new AbortController().signal,f.fetcher);
 assert.ok(parsed<=f.eventsCount,'parse each completed event timestamp at most once, not in the sort comparator');
 assert.equal(f.calls.filter(p=>p.includes('/schedule')).length,6,'preserve all three seasons and both teams');
 assert.equal(report.snapshotId,expected[league].snapshotId);
 assert.equal(report.reportFingerprint,expected[league].reportFingerprint);
 assert.equal(report.historyPartial,false);
 assert.equal(report.teams[0].selected.sample,5);
 assert.equal(report.teams[0].last10.sample,10);
 assert.equal(report.headToHead.sample,4,'older meetings beyond the recent sample are retained and deduplicated');
 assert.ok(report.headToHead.meetings.every(m=>Date.parse(m.date)<Date.parse(fixedNow)));
 assert.ok(report.teams.every(t=>t.recent.every(g=>Date.parse(g.date)<Date.parse(fixedNow))));
 t.mock.method(globalThis,'fetch',f.fetcher);
 const api=await worker.fetch(new Request('https://fixture.invalid/api/teams/deep-dive?league='+league+'&left='+f.ids[0]+'&right='+f.ids[1]+'&sample=5'),env);
 assert.equal(api.status,200);const web=await api.json();
 const req=new Request('https://fixture.invalid/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'deep_dive_teams',arguments:{league,leftTeamId:f.ids[0],rightTeamId:f.ids[1],sample:5}}})});
 const rpc=(await (await observeRequest(req,r=>handleMcp(r,f.fetcher,env,true,'12345'))).json() as any).result;
 assert.equal(rpc.isError,false);assert.deepEqual(JSON.parse(rpc.content[0].text),web);assert.deepEqual(web,report);
});

test('failed season still marks history partial; valid older games are retained',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date(fixedNow)});
 const f=fixture('mlb',true);const r=await getTeamDeepDive('mlb',...f.ids as [string,string],5,new AbortController().signal,f.fetcher);
 assert.equal(r.historyPartial,true);assert.equal(r.teams[0].historyPartial,false);assert.equal(r.teams[1].historyPartial,true);
 assert.equal(r.teams[0].selected.sample,5);assert.equal(r.teams[1].selected.sample,5);
});

test('malformed event normalization never silently becomes partial history',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date(fixedNow)});
 const f=fixture('ncaam');
 const malformed:typeof fetch=async(input,init)=>String(input).includes('/teams/150/schedule?season=2026')
  ?Response.json({events:[null]}):f.fetcher(input,init);
 await assert.rejects(getTeamDeepDive('ncaam',f.ids[0],f.ids[1],5,new AbortController().signal,malformed),TypeError);
});
