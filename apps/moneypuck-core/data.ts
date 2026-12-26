// Shared snapshot contract. No network calls in this module.
export const kinds = ['teams','skaters','goalies','lines'] as const;
export type Kind = typeof kinds[number];
export type Row = Record<string,string|number|null>;
export type Manifest = {version:1; origin?:'offline-import'; season:number; harvestedAt:string; prefix:string; datasets:Record<Kind,{source:string;rows:number;bytes:number}>};
export type ReadBucket = { get(key:string):Promise<{text():Promise<string>}|null> };
export type WriteBucket = ReadBucket & { put(key:string,value:string):Promise<unknown> };
export const attribution = 'Data: MoneyPuck.com';
export const manifestKey = 'current.json';
export const snapshotMaxAgeMs=36*3600000;
const teamAliases:Record<string,string>={LA:'LAK',SJ:'SJS',TB:'TBL',UT:'UTA',UTAH:'UTA',LV:'VGK',NJ:'NJD'};
export const normalizeMoneyPuckTeam=(team:string)=>Object.hasOwn(teamAliases,team)?teamAliases[team]:team;
export const seasonFor = (d:Date) => d.getUTCFullYear() - (d.getUTCMonth()<6?1:0);
export const sourceUrl = (season:number,kind:Kind) => 'https://moneypuck.com/moneypuck/playerData/seasonSummary/'+season+'/regular/'+kind+'.csv';
export function parseCsv(text:string):string[][] {
  const rows:string[][]=[]; let row:string[]=[], field='', quoted=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(c==='"'){if(quoted&&text[i+1]==='"'){field+='"';i++;}else quoted=!quoted;}
    else if(c===','&&!quoted){row.push(field);field='';}
    else if((c==='\r'||c==='\n')&&!quoted){if(c==='\r'&&text[i+1]==='\n')i++;row.push(field);if(row.some(Boolean))rows.push(row);row=[];field='';}
    else field+=c;
  }
  if(quoted)throw Error('Unterminated CSV field');
  row.push(field);if(row.some(Boolean))rows.push(row);
  return rows;
}
const metrics=['games_played','icetime','iceTime','xGoalsPercentage','xGoalsFor','xGoalsAgainst','highDangerShotsFor','highDangerShotsAgainst','I_F_xGoals','I_F_goals','I_F_shotsOnGoal','goals','xGoals','ongoal','highDangerShots','highDangerGoals','highDangerxGoals','goalsAgainst','xGoalsAgainst'];
const identity=['team','situation','name','playerId','position','lineId'];
const lineMetrics=['season','corsiPercentage','fenwickPercentage','goalsFor','giveawaysFor','giveawaysAgainst','dZoneGiveawaysFor','dZoneGiveawaysAgainst','highDangerxGoalsFor','highDangerxGoalsAgainst','shotAttemptsFor','shotAttemptsAgainst','unblockedShotAttemptsFor','unblockedShotAttemptsAgainst'];
export function projectCsv(csv:string,kind:Kind):Row[]{
  const records=parseCsv(csv);const header=records.shift()?.map((h,i)=>i===0?h.replace(/^\uFEFF/,''):h);
  if(!header||!records.length)throw Error('Invalid '+kind+' CSV header or empty dataset');
  const columnIndex=new Map<string,number>(),duplicateNames=new Set<string>();
  header.forEach((name,i)=>{if(columnIndex.has(name))duplicateNames.add(name);else columnIndex.set(name,i);});
  const duplicates=[...duplicateNames];
  const teamColumns=header.flatMap((name,i)=>name==='team'?[i]:[]);
  // The published teams CSV repeats the team header. Accept only that known
  // duplicate, and require identical values in every row before projection.
  if(duplicates.length&&(kind!=='teams'||duplicates.length!==1||duplicates[0]!=='team'||teamColumns.length!==2))
    throw Error('Unexpected duplicate '+kind+' CSV columns: '+duplicates.join(','));

  const required=kind==='teams'?['team','situation','games_played','xGoalsFor','xGoalsAgainst']:kind==='lines'?['team','situation','name','lineId','position','season','games_played','icetime','xGoalsFor','xGoalsAgainst','corsiPercentage','fenwickPercentage']:kind==='goalies'?['team','situation','name','playerId','goals','xGoals']:['team','situation','name','playerId','I_F_xGoals'];
  if(required.some(k=>!columnIndex.has(k)))throw Error('Missing '+kind+' columns: '+required.filter(k=>!columnIndex.has(k)).join(','));
  // Resolve column offsets and identity flags once, not for every row.
  const fields=[...new Set([...identity,...metrics,...(kind==='lines'?lineMetrics:[])])].filter(k=>columnIndex.has(k)).map(key=>({key,index:columnIndex.get(key)!,identity:identity.includes(key)}));
  const requiredMetrics=required.filter(k=>!identity.includes(k));
  const out=records.map(record=>{
    if(record.length!==header.length)throw Error(kind+' CSV row width mismatch');
    if(teamColumns.length===2&&record[teamColumns[0]]!==record[teamColumns[1]])throw Error('Conflicting duplicate team values');
    const r:Row={};
    for(const field of fields){const k=field.key,v=record[field.index].trim();if(field.identity)r[k]=v;else{const n=v===''?null:Number(v);if(n!==null&&!Number.isFinite(n))throw Error('Invalid metric '+k);r[k]=n;}}
    if(!r.team||!r.situation||(kind==='lines'?(!r.name||!r.lineId||!['line','pairing'].includes(String(r.position))||r.situation!=='5on5'):kind!=='teams'&&(!r.name||!r.playerId)))throw Error('Missing row identity');
    for(const k of requiredMetrics)if(typeof r[k]!=='number')throw Error('Missing metric '+k);
    if(kind==='teams'||kind==='lines'){
      const a=Number(r.xGoalsFor),b=Number(r.xGoalsAgainst),seconds=Number(r.iceTime??r.icetime);
      r.xgShare=a+b>0?a/(a+b):null;r.xgf60=seconds>0?a*3600/seconds:null;r.xga60=seconds>0?b*3600/seconds:null;
    }
    if(kind==='goalies')r.goalsSavedAboveExpected=Number(r.xGoals)-Number(r.goals);
    return r;
  });
  if(kind==='teams'&&new Set(out.filter(r=>r.situation==='5on5').map(r=>r.team)).size<30)throw Error('Incomplete NHL team coverage');
  if(kind==='lines'&&(new Set(out.filter(r=>r.position==='line').map(r=>r.team)).size<30||new Set(out.filter(r=>r.position==='pairing').map(r=>r.team)).size<30))throw Error('Incomplete line coverage');
  if(kind!=='teams'&&kind!=='lines'&&new Set(out.map(r=>r.playerId)).size<(kind==='goalies'?30:300))throw Error('Incomplete player coverage');
  return out;
}
export async function readManifest(bucket:ReadBucket):Promise<Manifest>{
  const obj=await bucket.get(manifestKey);if(!obj)throw Error('No successful harvest');
  const m=JSON.parse(await obj.text()) as Manifest;
  if((m.origin!==undefined&&m.origin!=='offline-import')||m.version!==1||!Number.isInteger(m.season)||!Number.isFinite(Date.parse(m.harvestedAt))||!/^snapshots\/\d{4}\/[0-9a-f-]+$/.test(m.prefix)||!kinds.every(k=>m.datasets?.[k]?.rows>0))throw Error('Invalid manifest');
  return m;
}
export function metadata(m:Manifest,now=Date.now()){
  return {attribution,season:m.season,harvestedAt:m.harvestedAt,origin:m.origin??'provider-harvest',stale:m.origin==='offline-import'||now-Date.parse(m.harvestedAt)>snapshotMaxAgeMs||m.season!==seasonFor(new Date(now)),datasets:m.datasets};
}
