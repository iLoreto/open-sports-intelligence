// Offline, synthetic provider benchmark for #117. Never sends network requests.
// Measurements are process CPU and wall time in Node, not Cloudflare CPU budgets.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { analyzeMatchup } from '../worker/analysis-contract.ts';
import { getDeepDive, getTeamDeepDive } from '../worker/deep-dive.ts';

const left = {id:'1',displayName:'Fixture A'};
const right = {id:'2',displayName:'Fixture B'};
const competitor = (team, homeAway, score) => ({team,homeAway,score});
const competitors = (i) => [competitor(left,'home',1+i%3),competitor(right,'away',i%2)];
const eventDate = '2025-12-31T20:00:00Z';
const cases = [
  {name:'standard-ncaam', run: async fetcher => {
    const result=await analyzeMatchup('ncaam','100',new AbortController().signal,null,fetcher);
    assert.equal(result.status,200);
    return result.value;
  }},
  {name:'event-champions', run: fetcher => getDeepDive('champions','100',new AbortController().signal,fetcher)},
  {name:'team-epl', run: fetcher => getTeamDeepDive('epl','1','2',20,new AbortController().signal,fetcher)}
];

export function createFixture(variant, {forbiddenSummary=false,forbiddenSchedule=false}={}) {
  assert.ok(['compact','padded'].includes(variant));
  // Extra nested metadata stands for *unused* provider fields; it is synthetic,
  // not measured ESPN payload shape/size. Relevant rows remain identical.
  const extra = variant==='padded' ? Array.from({length:32},(_,i)=>({
    label:'unused metadata '+i, detail:'x'.repeat(160),
    values:Array.from({length:12},(_,j)=>({name:'unused stat '+j,value:j}))
  })) : undefined;
  const cache = new Map();
  let counts={calls:0,bytes:0,largestResponseBytes:0,forbidden:0};
  function response(url) {
    assert.equal(url.protocol,'https:');
    assert.equal(url.hostname,'site.api.espn.com');
    const path=url.pathname;
    const match=/\/teams\/([12])(?:\/schedule)?$/.exec(path);
    if(path.endsWith('/summary')) {
      if(forbiddenSummary)return {status:403,body:{error:'synthetic forbidden'}};
      return {body:{header:{season:{year:2025},competitions:[{date:eventDate,competitors:competitors(0)}]},injuries:[],unused:extra}};
    }
    if(path.endsWith('/standings'))return {body:{name:'Fixture group',standings:{entries:[left,right].map(team=>({team,stats:[{name:'overall',summary:'10-5'}],unused:extra}))}}};
    if(path.endsWith('/rankings'))return {body:{rankings:[{name:'AP Top 25',ranks:[{team:left,current:1},{team:right,current:2}]}]}};
    if(path.endsWith('/injuries'))return {body:{injuries:[left,right].map(team=>({team,injuries:[],unused:extra}))}};
    if(match&&path.endsWith('/schedule')){
      if(forbiddenSchedule)return {status:403,body:{error:'synthetic forbidden'}};
      const season=Number(url.searchParams.get('season'));
      assert.ok(Number.isSafeInteger(season)&&season>2000);
      const events=Array.from({length:64},(_,i)=>{
        const date=new Date(Date.UTC(season-1,0,i+1)).toISOString();
        return {id:String(season*1000+i),date,status:{type:{completed:true}},
          competitions:[{date,competitors:competitors(i)}],unused:extra};
      });
      return {body:{events}};
    }
    if(match)return {body:{team:match[1]==='1'?left:right,unused:extra}};
    throw Error('Unexpected fixture route');
  }
  const fetcher=async (input) => {
    const key=String(input);
    if(!cache.has(key)) {
      const {body,status=200}=response(new URL(key));
      const bytes=new TextEncoder().encode(JSON.stringify(body));
      assert.ok(bytes.byteLength<4*1024*1024,'fixture must remain within web-analysis cap');
      cache.set(key,{bytes,status});
    }
    const {bytes,status}=cache.get(key);
    counts.calls++;
    counts.bytes+=bytes.byteLength;
    counts.largestResponseBytes=Math.max(counts.largestResponseBytes,bytes.byteLength);
    if(status===403)counts.forbidden++;
    return new Response(bytes,{status,headers:{'Content-Type':'application/json'}});
  };
  return {fetcher,reset(){counts={calls:0,bytes:0,largestResponseBytes:0,forbidden:0};},
    stats(){return {...counts};}};
}

function summarize(numbers) {
  const x=[...numbers].sort((a,b)=>a-b);
  const round=n=>Math.round(n*1000)/1000;
  const middle=x.length>>1;
  return {min:round(x[0]),median:round(x.length%2?x[middle]:(x[middle-1]+x[middle])/2),max:round(x.at(-1))};
}
export async function runProfile(iterations=5) {
  assert.ok(Number.isInteger(iterations)&&iterations>=1&&iterations<=20,'iterations must be 1–20');
  const results=[];
  for(const item of cases){
    const variants=[];
    let reference;
    for(const variant of ['compact','padded']){
      const fixture=createFixture(variant);
      // Serialize fixtures before timing; warm the shared engine and response cache.
      const warm=await item.run(fixture.fetcher);
      assert.equal(warm.historyPartial,false);
      const {fetchedAt: _warmTime,...stable}=warm;
      if(reference)assert.deepEqual(stable,reference);
      else reference=stable;
      const cpu=[],wall=[];
      let bytes;
      for(let i=0;i<iterations;i++){
        fixture.reset();
        const start=performance.now(),cpuStart=process.cpuUsage();
        const report=await item.run(fixture.fetcher);
        const used=process.cpuUsage(cpuStart);
        cpu.push((used.user+used.system)/1000);
        wall.push(performance.now()-start);
        const {fetchedAt: _time,...normalized}=report;
        assert.deepEqual(normalized,stable);
        assert.equal(report.snapshotId,warm.snapshotId);
        assert.equal(report.reportFingerprint,warm.reportFingerprint);
        assert.equal(report.historyPartial,false);
        const current=fixture.stats();
        assert.ok(current.calls>0&&current.forbidden===0);
        if(bytes)assert.deepEqual(current,bytes);
        bytes=current;
      }
      variants.push({variant,...bytes,cpuMs:summarize(cpu),wallMs:summarize(wall),
        snapshotId:warm.snapshotId,reportFingerprint:warm.reportFingerprint??null});
    }
    assert.equal(variants[0].snapshotId,variants[1].snapshotId);
    assert.equal(variants[0].reportFingerprint,variants[1].reportFingerprint);
    assert.equal(variants[0].calls,variants[1].calls);
    assert.ok(variants[1].bytes>variants[0].bytes);
    results.push({case:item.name,variants});
  }
  return {node:process.version,iterations,scope:'synthetic offline process CPU; not production CPU entitlement or a capacity threshold',results};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const iterations=process.argv[2]===undefined?5:Number(process.argv[2]);
  console.log(JSON.stringify(await runProfile(iterations),null,2));
}
