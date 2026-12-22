import { harvest, harvestIfDue, attemptKey, checkpointKey, phases, harvestErrorCodes, type HarvestCheckpoint } from './index.ts';
import { readManifest, manifestKey, kinds, sourceUrl, seasonFor, parseCsv, projectCsv, metadata, type ReadBucket, type WriteBucket } from '../moneypuck-core/data.ts';

// Only an empty bucket may initiate a seed. The caller must prove that no
// deployed harvester exists before fetching upstream, avoiding cron overlap.
export async function seedInitial(bucket:WriteBucket,assertNoHarvester:()=>Promise<void>,fetcher:typeof fetch=fetch,now=new Date()){
  if(await bucket.get(manifestKey)){
    const manifest=await readManifest(bucket);
    return {status:'already-initialized',manifest};
  }
  await assertNoHarvester();
  const manifest=await harvestIfDue(bucket,fetcher,now);
  if(!manifest)throw Error('A harvest was attempted within 24 hours; no new upstream requests made');
  return {status:'initialized',manifest};
}

// Owner-triggered refresh uses the same provider budget and atomic publication
// as the scheduled Worker. The operator must first pause the live cron and
// ensure no invocation is still running; the API preflight fails closed.
export async function refreshExisting(bucket:WriteBucket,assertCronPaused:()=>Promise<void>,fetcher:typeof fetch=fetch,now=new Date()){
  await assertCronPaused();
  await readManifest(bucket); // This operation is not an initial seed.
  const manifest=await harvestIfDue(bucket,fetcher,now);
  if(!manifest)throw Error('Harvest cooldown active: no new upstream requests made; retry at least 24 hours after the last attempt');
  return {status:'refreshed',manifest};
}

// Operator-staged data is not a provider refresh. Preserve a valid attempt
// marker; if it was deleted or corrupted, restore a conservative cooldown
// before publishing the first snapshot or enabling the scheduled Worker.
async function ensureRecoveryCooldown(bucket:WriteBucket,now:Date){
  if(!Number.isFinite(now.valueOf()))throw Error('Invalid recovery time');
  const existing=await bucket.get(attemptKey);
  if(existing){
    // Read failures must propagate; only malformed contents are repairable.
    const raw=await existing.text();
    let prior:unknown;
    try{prior=JSON.parse(raw)?.attemptedAt;}catch{}
    if(typeof prior==='string'&&Number.isFinite(Date.parse(prior)))return;
  }
  const value=JSON.stringify({attemptedAt:now.toISOString()});
  await bucket.put(attemptKey,value);
  const stored=await bucket.get(attemptKey);
  if(!stored||await stored.text()!==value)throw Error('Recovery cooldown marker write verification failed');
}

export async function recoverInitial(bucket:WriteBucket,assertNoHarvester:()=>Promise<void>,now=new Date()){
  if(await bucket.get(manifestKey)){
    const manifest=await readManifest(bucket);
    if(manifest.origin!=='offline-import')throw Error('Refusing to replace a provider snapshot');
    return {status:'already-recovered',manifest};
  }
  await assertNoHarvester();
  const season=seasonFor(now);
  const files=new Map<string,string>();
  // Use the original four provider CSVs at the private bucket root.
  // The previous JSON recovery object is deliberately ignored.
  for(const kind of kinds){
    const key=kind+'.csv';
    const object=await bucket.get(key);
    if(!object)throw Error('Missing recovery object: '+key);
    const csv=await object.text();
    const bytes=new TextEncoder().encode(csv).byteLength;
    if(bytes===0)throw Error('Empty recovery object: '+key+' (0 bytes)');
    if(bytes>20*1024*1024)throw Error('Oversized recovery object: '+key);
    const records=parseCsv(csv),header=records.shift();
    const index=header?.indexOf('season')??-1;
    if(index<0||!records.length||records.some(row=>row[index]!==String(season)))throw Error('Recovery '+kind+' season mismatch');
    try{projectCsv(csv,kind);}catch(error){throw Error('Recovery '+key+' validation failed: '+(error instanceof Error?error.message:'unknown error'));}
    files.set(sourceUrl(season,kind),csv);
  }
  await ensureRecoveryCooldown(bucket,now);
  const offline:typeof fetch=async input=>{
    const csv=files.get(String(input));
    if(csv===undefined)throw Error('Unexpected offline source');
    return new Response(csv);
  };
  return {status:'recovered',manifest:await harvest(bucket,offline,now,'offline-import')};
}


// Read-only operator diagnostics: never call the provider, alter a cron,
// clear an attempt marker, or publish a snapshot. Claim keys record a
// scheduler claim, not completion; only the current manifest proves success.
export async function diagnoseHarvest(bucket:ReadBucket,readCronSchedules:()=>Promise<string[]>,now=new Date()){
  if(!Number.isFinite(now.valueOf()))throw Error('Invalid diagnostic time');
  const schedules=await readCronSchedules();
  const m=await readManifest(bucket);
  const marker=await bucket.get(attemptKey);
  const validTimestamp=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v));
  let attemptedAt:string|null=null;
  let attemptState:'missing'|'invalid'|'valid'='missing';
  if(marker){
    const raw=await marker.text(); // Storage/read failures propagate.
    let value:unknown;
    try{value=JSON.parse(raw)?.attemptedAt;}catch{}
    if(validTimestamp(value)&&Date.parse(value)<=+now){
      attemptedAt=new Date(value).toISOString();attemptState='valid';
    }else attemptState='invalid';
  }
  const days=[0,1,2].map(offset=>new Date(+now-offset*86400000).toISOString().slice(0,10));
  const schedulerClaims=await Promise.all(days.map(async day=>{
    const object=await bucket.get('attempts/'+day);
    if(!object)return {day,state:'missing',claimedAt:null};
    const raw=await object.text();
    const valid=validTimestamp(raw)&&new Date(raw).toISOString().slice(0,10)===day&&Date.parse(raw)<=+now;
    return {day,state:valid?'present':'invalid',claimedAt:valid?new Date(raw).toISOString():null};
  }));
  const eligibleAt=attemptedAt?new Date(Date.parse(attemptedAt)+86400000).toISOString():null;
  const checkpointObject=await bucket.get(checkpointKey);
  let checkpoint:{state:'missing'|'invalid'|'older-attempt'}|HarvestCheckpoint={state:'missing'};
  if(checkpointObject){
    const raw=await checkpointObject.text();
    let value:Partial<HarvestCheckpoint>|undefined;
    try{const parsed=JSON.parse(raw);if(parsed&&typeof parsed==='object')value=parsed;}catch{}
    const datasetPhase=value&&['fetch','validate','write-csv','write-json'].includes(String(value.phase));
    const valid=value?.version===1&&validTimestamp(value.attemptedAt)&&Date.parse(value.attemptedAt)<=+now&&
      ['running','failed','published'].includes(String(value.state))&&phases.includes(value.phase as HarvestCheckpoint['phase'])&&
      (datasetPhase?kinds.includes(value.dataset as typeof kinds[number]):value.dataset===null)&&
      (value.state==='published'?value.phase==='published':value.phase!=='published')&&
      (value.state==='failed'?harvestErrorCodes.some(code=>code===value.errorCode):value.errorCode===undefined)&&
      (value.errorCode==='provider_redirect'?Number.isInteger(value.httpStatus)&&Number(value.httpStatus)>=300&&Number(value.httpStatus)<400:
        value.errorCode==='provider_http'?Number.isInteger(value.httpStatus)&&Number(value.httpStatus)>=100&&Number(value.httpStatus)<=599:value.httpStatus===undefined);
    if(!valid)checkpoint={state:'invalid'};
    else if(!attemptedAt||Date.parse(value!.attemptedAt!)!==Date.parse(attemptedAt))checkpoint={state:'older-attempt'};
    else{
      // Never echo arbitrary marker contents, upstream bodies or credentials.
      const v=value as HarvestCheckpoint;
      checkpoint={version:1,attemptedAt:v.attemptedAt,state:v.state,phase:v.phase,dataset:v.dataset,
        ...(v.errorCode?{errorCode:v.errorCode}:{}),...(v.httpStatus!==undefined?{httpStatus:v.httpStatus}:{})};
    }
  }
  return {
    checkedAt:now.toISOString(),schedules,snapshot:metadata(m,+now),
    lastAttempt:{state:attemptState,attemptedAt,eligibleAt,
      cooldownActive:eligibleAt===null?null:Date.parse(eligibleAt)>+now,
      publishedProviderSnapshot:attemptedAt===null?null:m.origin!=='offline-import'&&Date.parse(m.harvestedAt)>=Date.parse(attemptedAt)},
    schedulerClaims,checkpoint,
    coverage:'Read-only R2 markers and Cloudflare schedule configuration. Claims are not successful invocations; missing claims do not prove cron did not run. A matching failed checkpoint identifies the failing stage; a running checkpoint identifies only the last reached stage (including possible abrupt termination). The manifest is authoritative for successful publication. No provider requests or writes made.'
  };
}

export function cloudflareSeedAdapter(account:string,token:string,request:typeof fetch=fetch){
  if(!/^[0-9a-f]{32}$/i.test(account)||!token)throw Error('Cloudflare account ID or token missing/invalid');
  const root='https://api.cloudflare.com/client/v4/accounts/'+account;
  const base=root+'/r2/buckets/moneypuck-data/objects/';
  const call=(url:string,init:RequestInit={})=>request(url,{...init,redirect:'error',signal:AbortSignal.timeout(60000),
    headers:{Authorization:'Bearer '+token,...init.headers}});
  const url=(key:string)=>base+key.split('/').map(encodeURIComponent).join('/');
  const bucket:WriteBucket={
    async get(key){
      const r=await call(url(key));
      if(r.status===404){
        const error=await r.json() as {errors?:{code:number}[]};
        if(error.errors?.some(e=>e.code===10007))return null;
        // A 404 may also indicate a missing bucket or an inaccessible resource.
        // Verify the bucket's object listing before accepting absence.
        const list=await call(base.slice(0,-1)+'?prefix='+encodeURIComponent(key));
        if(!list.ok)throw Error('R2 object listing failed: HTTP '+list.status);
        const envelope=await list.json() as {success?:boolean;result?:{objects?:{key:string}[];truncated?:boolean}|{key:string}[];result_info?:{is_truncated?:boolean;cursor?:string}};
        const objects=Array.isArray(envelope.result)?envelope.result:envelope.result?.objects;
        if(!envelope.success||!Array.isArray(objects)||envelope.result_info?.is_truncated||envelope.result_info?.cursor||(!Array.isArray(envelope.result)&&envelope.result?.truncated)||objects.some(o=>o.key===key))throw Error('Cannot verify missing R2 object');
        return null;
      }
      if(!r.ok)throw Error('R2 object read failed: HTTP '+r.status);
      const data=await r.text();
      return {text:async()=>data};
    },
    async put(key,value){
      const r=await call(url(key),{method:'PUT',headers:{'Content-Type':'application/octet-stream'},body:value});
      if(!r.ok)throw Error('R2 object write failed: HTTP '+r.status);
      const result=await r.json() as {success?:boolean};
      if(result.success!==true)throw Error('R2 object write rejected');
    }
  };
  async function assertNoHarvester(){
    const r=await call(root+'/workers/scripts');
    if(!r.ok)throw Error('Cannot verify existing Workers: HTTP '+r.status);
    const data=await r.json() as {success?:boolean;result?:{id:string}[];result_info?:{cursor?:string;total_count?:number}};
    if(!data.success||!Array.isArray(data.result)||data.result_info?.cursor||(data.result_info?.total_count??0)>data.result.length)throw Error('Incomplete Worker inventory');
    if(data.result.some(w=>w.id==='moneypuck-harvester'))throw Error('Harvester already deployed with no snapshot; stop and inspect scheduled execution before seeding');
  }
  async function readCronSchedules(){
    const r=await call(root+'/workers/scripts/moneypuck-harvester/schedules');
    if(!r.ok)throw Error('Cannot verify paused harvester cron: HTTP '+r.status);
    const data=await r.json() as {success?:boolean;result?:unknown[]|{schedules?:unknown[]};result_info?:{cursor?:string;total_count?:number}};
    const schedules=Array.isArray(data.result)?data.result:data.result?.schedules;
    if(data.success!==true||!Array.isArray(schedules)||data.result_info?.cursor||(data.result_info?.total_count??0)>schedules.length)throw Error('Cannot verify paused harvester cron: incomplete schedule inventory');
    if(!schedules.every(s=>s&&typeof s==='object'&&'cron' in s&&typeof s.cron==='string'&&s.cron.length<=100))throw Error('Cannot verify harvester cron: unexpected schedule schema');
    return schedules.map(s=>(s as {cron:string}).cron);
  }
  async function assertCronPaused(){
    const schedules=await readCronSchedules();
    if(schedules.length!==0)throw Error('Pause all moneypuck-harvester cron triggers and ensure no invocation is running before manual refresh');
  }
  return {bucket,assertNoHarvester,assertCronPaused,readCronSchedules};
}
if(import.meta.main){
  const {bucket,assertNoHarvester,assertCronPaused,readCronSchedules}=cloudflareSeedAdapter(process.env.CLOUDFLARE_ACCOUNT_ID??'',process.env.CLOUDFLARE_API_TOKEN??'');
  const args=process.argv.slice(2);
  if(args.length>1||args.some(arg=>arg!=='--recover'&&arg!=='--refresh'&&arg!=='--diagnose'))throw Error('Unknown or conflicting harvest operation');
  const result=args.includes('--diagnose')?await diagnoseHarvest(bucket,readCronSchedules):args.includes('--refresh')?await refreshExisting(bucket,assertCronPaused):args.includes('--recover')?await recoverInitial(bucket,assertNoHarvester):await seedInitial(bucket,assertNoHarvester);
  console.log(JSON.stringify(result,null,2));
}
