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


// #139: discover the concrete athlete event shape before enabling automatic
// history. No private $refs followed, no raw provider dump or scheduled probe.
if (process.env.GITHUB_EVENT_NAME !== 'schedule') {
  const { fetchEspnJson } = await import('../apps/sports-mcp-core/espn-service.ts');
  for (const [athleteId, fullName] of [['2504169','Charles Oliveira'],['4881999','Diego Lopes']]) {
    const source='https://site.web.api.espn.com/apis/common/v3/sports/mma/ufc/athletes/'+athleteId;
    try {
      const data=await fetchEspnJson(source,fetch,'gateway');
      if(data.athlete?.id!==athleteId || data.athlete?.fullName!==fullName || !Array.isArray(data.events))
        throw Error('Athlete identity or event array mismatch');
      const first=data.events.slice(0,3);
      const map=data.eventsMap;
      // Limit diagnostic shape to three entries; no raw links or market data.
      const safe=(value,depth=0)=>{
        if(depth>3) return Array.isArray(value)?'array':typeof value;
        if(Array.isArray(value))return value.slice(0,2).map(v=>safe(v,depth+1));
        if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).slice(0,30).filter(([k])=>!/(url|href|link|ref|odds|bet|market)/i.test(k)).map(([k,v])=>[k,safe(v,depth+1)]));
        return typeof value==='string'?value.slice(0,120):value;
      };
      console.log('UFC history shape '+JSON.stringify({athleteId,fullName,source,fetchedAt:new Date().toISOString(),eventCount:data.events.length,events:safe(first),mapType:Array.isArray(map)?'array':typeof map,mapEntries:map&&typeof map==='object'?safe(Object.entries(map).slice(0,3)):null}));
    } catch(err) {
      console.error('UFC history discovery unavailable '+athleteId+': '+(err instanceof Error?err.message:String(err)));
    }
  }
}
