import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeMatchup } from '../worker/analysis-contract.ts';
import { createFixture, runProfile } from './profile-analysis.mjs';

test('offline profile holds normalized inputs constant while increasing provider bytes',async()=>{
  const profile=await runProfile(1);
  assert.equal(profile.results.length,3);
  for(const {variants:[small,large]} of profile.results){
    assert.equal(small.snapshotId,large.snapshotId);
    assert.equal(small.reportFingerprint,large.reportFingerprint);
    assert.equal(small.calls,large.calls);
    assert.ok(large.bytes>small.bytes);
    assert.ok(large.largestResponseBytes<4*1024*1024);
    assert.ok(Number.isFinite(large.cpuMs.median));
  }
});

test('provider summary HTTP 403 is not caller authentication and is not retried',async()=>{
  const fixture=createFixture('compact',{forbiddenSummary:true});
  const result=await analyzeMatchup('ncaam','100',new AbortController().signal,null,fixture.fetcher);
  assert.equal(result.status,502);
  assert.equal(result.value.source,'ESPN');
  assert.equal(result.value.errorCode,'http');
  assert.equal(result.value.httpStatus,403);
  assert.equal(fixture.stats().calls,1);
  assert.equal(fixture.stats().forbidden,1);
  assert.equal(result.value.snapshotId,undefined);
});

test('schedule HTTP 403 stays partial rather than fabricating completed games',async()=>{
  const fixture=createFixture('compact',{forbiddenSchedule:true});
  const result=await analyzeMatchup('ncaam','100',new AbortController().signal,null,fixture.fetcher);
  assert.equal(result.status,200);
  assert.equal(result.value.historyPartial,true);
  assert.ok(result.value.teams.every(t=>t.historyPartial&&t.recent.length===0));
  assert.equal(result.value.headToHead.length,0);
  assert.equal(fixture.stats().forbidden,4);
});

test('opt-in payload probe counts decoded stream bytes without changing reports',async t=>{
  const {createAnalysisPayloadProbe}=await import('../worker/diagnostics.ts');
  const {getDeepDive,getTeamDeepDive}=await import('../worker/deep-dive.ts');
  const requestId='00000000-0000-4000-8000-000000000001';
  const signal=new AbortController().signal;
  assert.equal(createAnalysisPayloadProbe(undefined,requestId),undefined);
  assert.equal(createAnalysisPayloadProbe('true',requestId),undefined);
  assert.equal(createAnalysisPayloadProbe('enabled','untrusted'),undefined);
  const probe=createAnalysisPayloadProbe('enabled',requestId);
  assert.equal(probe('https://example.com/apis/site/v2/sports/soccer/eng.1/summary'),undefined);
  assert.equal(probe('https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/unrecognized'),undefined);
  const rows=[];
  t.mock.method(console,'log',row=>rows.push(row));
  const cases=[
    async (fetcher,enabled)=> (await analyzeMatchup('ncaam','100',signal,requestId,fetcher,enabled?'enabled':undefined)).value,
    (fetcher,enabled)=>getDeepDive('champions','100',signal,fetcher,createAnalysisPayloadProbe(enabled?'enabled':undefined,requestId)),
    (fetcher,enabled)=>getTeamDeepDive('epl','1','2',20,signal,fetcher,createAnalysisPayloadProbe(enabled?'enabled':undefined,requestId))
  ];
  for(const run of cases){
    const fixture=createFixture('padded');
    rows.length=0;
    const {fetchedAt:offTime,...off}=await run(fixture.fetcher,false);
    assert.equal(rows.filter(r=>r.event==='analysis_payload').length,0);
    fixture.reset();
    const {fetchedAt:onTime,...on}=await run(fixture.fetcher,true);
    assert.deepEqual(on,off);
    const samples=rows.filter(r=>r.event==='analysis_payload');
    const {calls,bytes}=fixture.stats();
    assert.equal(samples.length,calls*3);
    assert.equal(samples.filter(r=>r.stage==='body_ready').reduce((sum,r)=>sum+r.payloadBytes,0),bytes);
    for(let i=1;i<=calls;i++){
      const group=samples.filter(r=>r.readIndex===i);
      assert.deepEqual(group.map(r=>r.stage),['body_ready','parse_start','parse_end']);
      assert.ok(group.every(r=>r.requestId===requestId&&r.provider==='espn'&&r.httpStatus===200&&r.payloadBytes===group[0].payloadBytes&&r.limitBytes>=r.payloadBytes));
      for(const row of group){
        assert.ok(['summary','schedule','standings','injuries','rankings','team_profile'].includes(row.operation));
        assert.deepEqual(Object.keys(row).sort(),['service','event','requestId','provider','operation','readIndex','stage','payloadBytes','limitBytes','httpStatus'].sort());
      }
    }
    assert.doesNotMatch(JSON.stringify(samples),/https?:|Fixture A|unused metadata|\?event=|\?season=/);
  }
});

test('HTTP 403 probe records status and no bytes; does not retry or read error body',async t=>{
  const rows=[];
  t.mock.method(console,'log',row=>rows.push(row));
  const fixture=createFixture('compact',{forbiddenSummary:true});
  const result=await analyzeMatchup('ncaam','100',new AbortController().signal,'00000000-0000-4000-8000-000000000001',fixture.fetcher,'enabled');
  assert.equal(result.status,502);
  assert.equal(result.value.httpStatus,403);
  assert.equal(fixture.stats().calls,1);
  const samples=rows.filter(r=>r.event==='analysis_payload');
  assert.equal(samples.length,1);
  assert.equal(samples[0].stage,'http_error');
  assert.equal(samples[0].httpStatus,403);
  assert.equal(samples[0].payloadBytes,null);
  assert.doesNotMatch(JSON.stringify(samples),/synthetic forbidden/);
});

test('Worker API and authorized MCP use the same opt-in probe on all three analysis routes',async t=>{
  const {default:worker}=await import('../worker/index.ts');
  const {handleMcp}=await import('../worker/mcp.ts');
  const {observeRequest,REQUEST_ID_HEADER}=await import('../worker/diagnostics.ts');
  const allow={limit:async()=>({success:true})};
  const env={ASSETS:{fetch:async()=>new Response('asset')},DEEP_DIVE_ACCESS:'free',
    SPORTS_CLIENT_RATE_LIMIT:allow,SPORTS_SERVICE_RATE_LIMIT:allow,SPORTS_PROVIDER_RATE_LIMIT:allow,SPORTS_HEAVY_RATE_LIMIT:allow};
  const fixture=createFixture('compact');
  t.mock.method(globalThis,'fetch',fixture.fetcher);
  const rows=[];
  t.mock.method(console,'log',row=>rows.push(row));
  const cases=[
    ['/api/games/analyze?league=ncaam&game=100','analyze_matchup',{league:'ncaam',eventId:'100'}],
    ['/api/games/deep-dive?league=champions&game=100','deep_dive_matchup',{league:'champions',eventId:'100'}],
    ['/api/teams/deep-dive?league=epl&left=1&right=2&sample=20','deep_dive_teams',{league:'epl',leftTeamId:'1',rightTeamId:'2',sample:20}]
  ];
  const stable=({fetchedAt,...value})=>value;
  for(const [url,name,args] of cases){
    const reports=[];
    for(const flag of [undefined,'enabled']){
      const settings={...env,ANALYSIS_PAYLOAD_DIAGNOSTICS:flag};
      const api=await worker.fetch(new Request('https://example.test'+url),settings);
      assert.equal(api.status,200);
      const apiReport=await api.json();
      const rpc=new Request('https://example.test/mcp',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
      const mcp=await observeRequest(rpc,req=>handleMcp(req,fixture.fetcher,settings,true,'12345'));
      assert.equal(mcp.status,200);
      const payload=(await mcp.json()).result;
      assert.equal(payload.isError,false);
      const mcpReport=JSON.parse(payload.content[0].text);
      assert.deepEqual(stable(apiReport),stable(mcpReport));
      reports.push(stable(apiReport));
      for(const response of [api,mcp]){
        const id=response.headers.get(REQUEST_ID_HEADER);
        const samples=rows.filter(r=>r.event==='analysis_payload'&&r.requestId===id);
        assert.equal(samples.length>0,flag==='enabled');
        if(flag)assert.ok(samples.some(r=>r.stage==='parse_end'&&r.payloadBytes>0));
      }
    }
    assert.deepEqual(reports[0],reports[1]);
  }
});

// NCAAM conference IDs come from the actual header/profile shape, not team names
// or caller arguments. The scoped responses retain the existing standings schema.
function conferenceFixture({same=false,missing=false,invalid=false,failed=false,mismatched=false,missingRow=false}={}){
  const fixture=createFixture('compact'),calls=[];
  const groupId=(id)=>id==='1'?'8':same?'8':'2';
  const groups=id=>id==='2'&&missing?undefined:{id:id==='2'&&invalid?'2&limit=999':groupId(id),isConference:true,parent:{id:'50'}};
  const fetcher=async input=>{
    const u=new URL(String(input));calls.push(u);
    if(u.pathname.endsWith('/standings')){
      const group=u.searchParams.get('group');
      if(group){
        if(failed&&group==='2')return new Response('upstream denied',{status:403});
        const ids=['1','2'].filter(id=>groupId(id)===group&&!(missingRow&&id==='2'));
        const rows=ids.map(id=>({team:{id},stats:[{name:'overall',summary:id==='1'?'10-3':'11-2'}]}));
        return Response.json({id:mismatched&&group==='2'?'99':group,isConference:true,name:'Conference '+group,standings:{entries:rows}});
      }
    }
    const res=await fixture.fetcher(input);
    if(u.pathname.endsWith('/summary')){
      const body=await res.json();
      for(const c of body.header.competitions[0].competitors)c.team={...c.team,groups:groups(c.team.id)};
      return Response.json(body);
    }
    if(/\/teams\/[12]$/.test(u.pathname)){
      const body=await res.json();body.team={...body.team,groups:groups(body.team.id)};
      return Response.json(body);
    }
    return res;
  };
  return {fetcher,calls,groups:()=>calls.filter(u=>u.pathname.endsWith('/standings')).map(u=>u.searchParams.get('group'))};
}

test('NCAAM uses only the two verified conference feeds, for all three analysis contracts',async t=>{
  const {default:worker}=await import('../worker/index.ts');
  const {handleMcp}=await import('../worker/mcp.ts');
  const {observeRequest}=await import('../worker/diagnostics.ts');
  const allow={limit:async()=>({success:true})};
  const env={ASSETS:{fetch:async()=>new Response('asset')},DEEP_DIVE_ACCESS:'free',
    SPORTS_CLIENT_RATE_LIMIT:allow,SPORTS_SERVICE_RATE_LIMIT:allow,SPORTS_PROVIDER_RATE_LIMIT:allow,SPORTS_HEAVY_RATE_LIMIT:allow};
  const cases=[
    ['/api/games/analyze?league=ncaam&game=100','analyze_matchup',{league:'ncaam',eventId:'100'}],
    ['/api/games/deep-dive?league=ncaam&game=100','deep_dive_matchup',{league:'ncaam',eventId:'100'}],
    ['/api/teams/deep-dive?league=ncaam&left=1&right=2&sample=20','deep_dive_teams',{league:'ncaam',leftTeamId:'1',rightTeamId:'2',sample:20}]
  ];
  t.mock.method(console,'log',()=>{});
  for(const [path,name,args] of cases){
    const fixture=conferenceFixture();
    const mock=t.mock.method(globalThis,'fetch',fixture.fetcher);
    const rest=await worker.fetch(new Request('https://example.test'+path),env);
    mock.mock.restore();
    assert.equal(rest.status,200);
    const {fetchedAt:restAt,...api}=await rest.json();
    assert.deepEqual(fixture.groups().sort(),['2','8']);
    assert.deepEqual(api.teams.map(t=>t.standing),[{rank:null,group:'Conference 8',record:'10-3'},{rank:null,group:'Conference 2',record:'11-2'}]);
    assert.ok(api.teams.every(t=>!Object.hasOwn(t,'conferenceId')&&!Object.hasOwn(t,'groups')));
    fixture.calls.length=0;
    const rpc=new Request('https://example.test/mcp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    const response=await observeRequest(rpc,req=>handleMcp(req,fixture.fetcher,env,true,'12345'));
    const body=(await response.json()).result;
    assert.equal(body.isError,false);
    const {fetchedAt:mcpAt,...mcp}=JSON.parse(body.content[0].text);
    assert.deepEqual(mcp,api);
    assert.deepEqual(fixture.groups().sort(),['2','8']);
  }
});

test('NCAAM uses one request for same conference and legacy fallback for absent/invalid affiliation',async()=>{
  const signal=new AbortController().signal;
  for(const [options,expected] of [[{same:true},['8']],[{missing:true},[null]],[{invalid:true},[null]]]){
    const f=conferenceFixture(options);
    const report=await analyzeMatchup('ncaam','100',signal,null,f.fetcher);
    assert.equal(report.status,200);
    assert.deepEqual(f.groups(),expected);
    assert.ok(report.value.teams.every(t=>t.standing!==null));
  }
});

test('scoped NCAAM standings refuses wrong group, absent team or HTTP 403 without broad retry',async()=>{
  for(const options of [{failed:true},{mismatched:true},{missingRow:true}]){
    const f=conferenceFixture(options);
    const report=await analyzeMatchup('ncaam','100',new AbortController().signal,null,f.fetcher);
    assert.equal(report.status,200);
    assert.deepEqual(f.groups().sort(),['2','8']);
    assert.equal(report.value.teams[0].standing.record,'10-3');
    assert.equal(report.value.teams[1].standing,null);
  }
});
