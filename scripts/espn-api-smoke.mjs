#!/usr/bin/env node
// Live, read-only ESPN endpoint checks. No mock data or API key.
const root = 'https://site.api.espn.com';
const probes = [
  { name: 'NBA scoreboard', path: '/apis/site/v2/sports/basketball/nba/scoreboard', valid: x => Array.isArray(x.events) },
  { name: 'NBA teams', path: '/apis/site/v2/sports/basketball/nba/teams', valid: x => Array.isArray(x.sports?.[0]?.leagues?.[0]?.teams) && x.sports[0].leagues[0].teams.length >= 25 },
  { name: 'NFL scoreboard', path: '/apis/site/v2/sports/football/nfl/scoreboard', valid: x => Array.isArray(x.events) },
  { name: 'MLB scoreboard', path: '/apis/site/v2/sports/baseball/mlb/scoreboard', valid: x => Array.isArray(x.events) },
  { name: 'NHL scoreboard', path: '/apis/site/v2/sports/hockey/nhl/scoreboard', valid: x => Array.isArray(x.events) },
  { name: 'NBA standings', path: '/apis/v2/sports/basketball/nba/standings', valid: x => x && typeof x === 'object' && (Array.isArray(x.children) || Array.isArray(x.standings?.entries)) },
];
let failed = 0;
for (const p of probes) {
  try {
    const start = Date.now();
    const res = await fetch(root + p.path, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!p.valid(data)) throw new Error('unexpected JSON shape');
    console.log('PASS ' + p.name + ' (' + (Date.now() - start) + 'ms)');
  } catch (err) {
    failed++;
    console.error('FAIL ' + p.name + ': ' + (err instanceof Error ? err.message : String(err)));
  }
}
console.log(probes.length - failed + '/' + probes.length + ' live endpoints passed');
if (failed) process.exitCode = 1;


// #139: verify both main-event athlete identities and projected profile fields
// on PR/manual checks, not on the daily scheduled baseline.
if (process.env.GITHUB_EVENT_NAME !== 'schedule') {
  const { readEspn } = await import('../apps/sports-mcp-core/espn-service.ts');
  for (const [athleteId, fullName] of [['2504169','Charles Oliveira'],['4881999','Diego Lopes']]) {
    const r = await readEspn('get_ufc_fighter_profile', { league:'ufc', athleteId });
    if (!r.ok || r.value.data.fullName !== fullName ||
        !r.value.data.heightDisplay || !r.value.data.reachDisplay) {
      console.error('FAIL UFC profile '+athleteId+': '+JSON.stringify(r.ok ? {name:r.value.data.fullName,missingFields:r.value.data.missingFields} : r.value));
      process.exitCode = 1;
    } else {
      console.log('PASS UFC profile '+JSON.stringify(r.value));
    }
  }
}


// #139: check the automatic history service using the live indexed athlete
// and dated scoreboards. No new requests on the daily scheduled baseline.
if (process.env.GITHUB_EVENT_NAME !== 'schedule') {
  const { readEspn } = await import('../apps/sports-mcp-core/espn-service.ts');
  // Freeze a historical regression cutoff; today’s fights must not appear.
  for (const [athleteId,expectedBout] of [['2504169','401838265'],['4881999','401863580']]) {
    const result=await readEspn('get_ufc_fighter_history',{league:'ufc',athleteId,cutoff:'20261212'});
    if(!result.ok){
      console.error('FAIL UFC automatic history '+athleteId+': '+JSON.stringify(result.value));
      process.exitCode=1;
      continue;
    }
    const data=result.value.data;
    const latest=data.recent10?.bouts??[];
    const evidence={athleteId,source:result.value.source,fetchedAt:result.value.fetchedAt,
      discoverySource:data.discovery?.source,listedEvents:data.discovery?.listedEvents,
      requestedDates:data.discovery?.selectedDates,matchedCompletedBouts:data.matchedCompletedBouts,
      failedDates:data.sources.filter(s=>s.status==='error').map(s=>({date:s.date,error:s.error})),
      unverifiedCandidates:data.discovery?.unverifiedCandidates,
      recent:latest.map(b=>({boutId:b.boutId,date:b.date,opponentName:b.opponentName,result:b.result}))};
    if(data.historyMode!=='automatic'||!latest.some(b=>b.boutId===expectedBout)){
      console.error('FAIL UFC automatic history '+JSON.stringify(evidence));
      process.exitCode=1;
    }else console.log('PASS UFC automatic history '+JSON.stringify(evidence));
  }
}

// #117: exercise the shared NCAAM conference standings route against ESPN on
// PR/manual/push checks only; never add a scheduled or production Worker probe.
// This historical event identifies two different conferences in ESPN's header.
if(process.env.GITHUB_EVENT_NAME!=='schedule'){
  const {getMatchupAnalysis}=await import('../apps/web/worker/matchup-analysis.ts');
  const reads=[];
  const probe=url=>{
    const u=new URL(url);
    if(!u.pathname.endsWith('/standings'))return undefined;
    const group=u.searchParams.get('group');
    return sample=>{if(sample.stage==='parse_end')reads.push({group,bytes:sample.payloadBytes,http:sample.httpStatus});};
  };
  try{
    const report=await getMatchupAnalysis('ncaam','401909692',AbortSignal.timeout(20000),{probe});
    const selected=report.teams.map(t=>({id:t.id,standing:t.standing}));
    if(selected.map(t=>t.id).sort().join(',')!=='150,2641'||selected.some(t=>!t.standing?.record)||
       reads.length!==2||reads.some(r=>!r.group||r.http!==200||!Number.isSafeInteger(r.bytes)||r.bytes<=0)||
       new Set(reads.map(r=>r.group)).size!==2||reads.reduce((n,r)=>n+r.bytes,0)>=4*1024*1024){
      throw new Error('Scoped standings unavailable or unexpectedly broad');
    }
    console.log('PASS NCAAM scoped standings '+JSON.stringify({fetchedAt:report.fetchedAt,reads,selected}));
  }catch(err){
    console.error('FAIL NCAAM scoped standings: '+(err instanceof Error?err.message:'provider unavailable'));
    process.exitCode=1;
  }
}
