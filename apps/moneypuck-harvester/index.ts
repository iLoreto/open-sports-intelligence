import { kinds, sourceUrl, seasonFor, projectCsv, manifestKey, readManifest, type Manifest, type WriteBucket } from '../moneypuck-core/data.ts';
type ScheduledBucket=WriteBucket & {put(key:string,value:string,options?:{onlyIf:{etagDoesNotMatch:string}}):Promise<unknown>};
type Env={DATASETS:ScheduledBucket};
export const attemptKey='last-attempt.json';
const interval=24*3600000;
const maxBytes=20*1024*1024;
async function boundedCsv(response:Response):Promise<string>{
  if(!response.ok||!response.body)throw Error('MoneyPuck HTTP '+response.status);
  const reader=response.body.getReader(),decoder=new TextDecoder();let bytes=0,text='';
  try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>maxBytes){await reader.cancel();throw Error('CSV exceeds size limit');}text+=decoder.decode(value,{stream:true});}return text+decoder.decode();}finally{reader.releaseLock();}
}
export async function harvest(bucket:WriteBucket,fetcher:typeof fetch=fetch,now=new Date(),origin?:Manifest['origin']):Promise<Manifest>{
  const season=seasonFor(now),prefix='snapshots/'+season+'/'+crypto.randomUUID();
  const datasets={} as Manifest['datasets'];
  for(const kind of kinds){
    const source=sourceUrl(season,kind);
    const csv=await boundedCsv(await fetcher(source,{headers:{Accept:'text/csv'},redirect:'error',signal:AbortSignal.timeout(30000)}));
    let rows;
    try{rows=projectCsv(csv,kind);}catch(error){throw Error('MoneyPuck '+kind+'.csv validation failed: '+(error instanceof Error?error.message:'unknown error'));}

    await bucket.put(prefix+'/'+kind+'.csv',csv);
    await bucket.put(prefix+'/'+kind+'.json',JSON.stringify(rows));
    datasets[kind]={source,rows:rows.length,bytes:new TextEncoder().encode(csv).byteLength};
  }
  const manifest:Manifest={version:1,season,harvestedAt:now.toISOString(),prefix,datasets,...(origin?{origin}:{})};
  // Commit pointer last; a partial harvest can never replace the previous complete snapshot.
  await bucket.put(manifestKey,JSON.stringify(manifest));
  return manifest;
}
// A failed attempt counts toward the provider request budget too. Do not
// reinterpret read/authentication/invalid-manifest errors as empty storage.
export async function harvestIfDue(bucket:WriteBucket,fetcher:typeof fetch=fetch,now=new Date(),claim?:()=>Promise<boolean>):Promise<Manifest|null>{
  const stamp=now.valueOf();
  if(!Number.isFinite(stamp))throw Error('Invalid harvest time');
  const attempt=await bucket.get(attemptKey);
  if(attempt){
    const prior=JSON.parse(await attempt.text());
    const previous=Date.parse(prior.attemptedAt);
    if(!Number.isFinite(previous))throw Error('Invalid harvest attempt marker');
    if(stamp-previous<interval)return null;
  }
  // Protect snapshots produced by releases predating the attempt marker.
  if(await bucket.get(manifestKey)){
    const previous=await readManifest(bucket);
    if(previous.origin!=='offline-import'&&stamp-Date.parse(previous.harvestedAt)<interval)return null;
  }
  if(claim&&!(await claim()))return null;
  await bucket.put(attemptKey,JSON.stringify({attemptedAt:now.toISOString()}));
  return harvest(bucket,fetcher,now);
}
export default {
  async scheduled(event:{scheduledTime:number},env:Env){
    const now=new Date(event.scheduledTime);
    // R2 conditional creation makes replay of the same UTC scheduled date a no-op.
    // The bootstrap runs before a harvester exists, under serialized owner workflow.
    await harvestIfDue(env.DATASETS,fetch,now,async()=>!!(await env.DATASETS.put(
      'attempts/'+now.toISOString().slice(0,10),now.toISOString(),{onlyIf:{etagDoesNotMatch:'*'}})));
  },
  fetch(){return new Response('Not found',{status:404});}
};
