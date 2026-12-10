import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { kinds, readManifest, metadata, sourceUrl, projectCsv, type ReadBucket } from './data.ts';
import { query } from '../moneypuck-mcp/index.ts';

// Pin the manifest for the entire check, even if a scheduled harvest publishes a new one.
export async function verifySnapshot(source:ReadBucket, now=Date.now(),allowOffline=false){
  const manifest=await readManifest(source);
  const offline=manifest.origin==='offline-import';
  assert.equal(manifest.season,new Date(now).getUTCFullYear()-(new Date(now).getUTCMonth()<6?1:0),'Snapshot wrong season');
  assert.equal(metadata(manifest,now).stale,offline&&allowOffline,'Snapshot stale or wrong season');
  assert.ok(Date.parse(manifest.harvestedAt)<=now,'Snapshot timestamp is in the future');
  const objects=new Map<string,string>([['current.json',JSON.stringify(manifest)]]);
  const bucket:ReadBucket={get:async key=>objects.has(key)?{text:async()=>objects.get(key)!}:null};
  for(const kind of kinds){
    const meta=manifest.datasets[kind];
    assert.equal(meta.source,sourceUrl(manifest.season,kind),'Unexpected provider URL');
    const rawKey=manifest.prefix+'/'+kind+'.csv', jsonKey=manifest.prefix+'/'+kind+'.json';
    const raw=await source.get(rawKey), projected=await source.get(jsonKey);
    assert.ok(raw&&projected,'Missing snapshot objects: '+kind);
    const csv=await raw.text(), json=await projected.text();
    assert.equal(new TextEncoder().encode(csv).byteLength,meta.bytes,'Raw size mismatch: '+kind);
    const rows=projectCsv(csv,kind);
    assert.equal(rows.length,meta.rows,'Manifest count mismatch: '+kind);
    assert.deepEqual(JSON.parse(json),rows,'Projected rows differ from raw CSV: '+kind);
    objects.set(jsonKey,json);
  }
  const lineRows=JSON.parse(objects.get(manifest.prefix+'/lines.json')!) as import('./data.ts').Row[];
  const forward=lineRows.find(r=>r.position==='line')!,pairing=lineRows.find(r=>r.position==='pairing')!;
  assert.ok(forward&&pairing,'Missing line types');
  const calls=[
    ['get_dataset_status',{}],
    ['get_team_stats',{team:'BOS'}],
    ['get_expected_goals',{team:'BOS'}],
    ['get_skater_stats',{team:'BOS',limit:1}],
    ['get_goalie_stats',{team:'NYR',limit:1}],
    ['get_special_teams',{team:'BOS'}],
    ['get_forward_lines',{team:forward.team,limit:1}],
    ['get_defensive_pairings',{team:pairing.team,limit:1}],
    ['compare_lines',{left:forward.team,right:pairing.team,leftLineId:forward.lineId,rightLineId:pairing.lineId}],
    ['compare_teams',{left:'BOS',right:'NYR'}]
  ] as const;
  for(const [name,args] of calls){
    const result=await query(bucket,name,args as Record<string,unknown>,now);
    assert.equal(result.harvestedAt,manifest.harvestedAt);
    assert.equal(result.stale,offline&&allowOffline);
  }
  return {origin:manifest.origin??'provider-harvest',stale:metadata(manifest,now).stale,season:manifest.season,harvestedAt:manifest.harvestedAt,prefix:manifest.prefix,
    counts:Object.fromEntries(kinds.map(k=>[k,manifest.datasets[k].rows])),toolsChecked:calls.map(([name])=>name)};
}

async function main(){
  const directory=mkdtempSync(join(tmpdir(),'moneypuck-verify-'));
  const cwd=fileURLToPath(new URL('../web/',import.meta.url));
  try{
    let count=0;
    const bucket:ReadBucket={get:async key=>{
      const file=join(directory,String(++count));
      execFileSync('npx',['--no-install','wrangler','r2','object','get','moneypuck-data/'+key,'--remote','--file',file],
        {cwd,stdio:['ignore','ignore','inherit'],timeout:60000});
      const content=readFileSync(file,'utf8');
      return {text:async()=>content};
    }};
    console.log(JSON.stringify(await verifySnapshot(bucket,Date.now(),process.argv.includes('--allow-offline')),null,2));
  }finally{rmSync(directory,{recursive:true,force:true});}
}
if(import.meta.main) await main();
