import { kinds, sourceUrl, seasonFor, projectCsv, manifestKey, readManifest, type Manifest, type Kind, type WriteBucket } from '../moneypuck-core/data.ts';
type ScheduledBucket=WriteBucket & {put(key:string,value:string,options?:{onlyIf:{etagDoesNotMatch:string}}):Promise<unknown>};
type Env={DATASETS:ScheduledBucket};
export const attemptKey='last-attempt.json';
export const checkpointKey='last-harvest-status.json';
export const phases=['starting','fetch','validate','write-csv','write-json','publish','published'] as const;
export type HarvestPhase=typeof phases[number];
export type HarvestCheckpoint={version:1;attemptedAt:string;state:'running'|'failed'|'published';phase:HarvestPhase;dataset:Kind|null;errorCode?:string;httpStatus?:number};
type Progress=(phase:HarvestPhase,dataset:Kind|null)=>Promise<void>;
class ProviderHttpError extends Error{
  readonly status:number;
  constructor(status:number){super('MoneyPuck HTTP '+status);this.status=status;}
}
class CsvLimitError extends Error{}
function failureCode(error:unknown,phase:HarvestPhase){
  if(error instanceof ProviderHttpError)return {errorCode:'provider_http',httpStatus:error.status};
  if(error instanceof CsvLimitError)return {errorCode:'csv_oversize'};
  if(error instanceof Error&&error.name==='TimeoutError')return {errorCode:'timeout'};
  return {errorCode:phase==='fetch'?'provider_fetch_or_stream':phase==='validate'?'csv_validation':phase==='publish'||phase==='write-csv'||phase==='write-json'?'storage_write':'harvest_failed'};
}

const interval=24*3600000;
const maxBytes=20*1024*1024;
async function boundedCsv(response:Response):Promise<string>{
  if(!response.ok)throw new ProviderHttpError(response.status);
  if(!response.body)throw Error('MoneyPuck response body missing');
  const reader=response.body.getReader(),decoder=new TextDecoder();let bytes=0,text='';
  try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>maxBytes){await reader.cancel().catch(()=>{});throw new CsvLimitError('CSV exceeds size limit');}text+=decoder.decode(value,{stream:true});}return text+decoder.decode();}finally{reader.releaseLock();}
}
export async function harvest(bucket:WriteBucket,fetcher:typeof fetch=fetch,now=new Date(),origin?:Manifest['origin'],progress?:Progress):Promise<Manifest>{
  const season=seasonFor(now),prefix='snapshots/'+season+'/'+crypto.randomUUID();
  const datasets={} as Manifest['datasets'];
  for(const kind of kinds){
    const source=sourceUrl(season,kind);
    await progress?.('fetch',kind);
    const csv=await boundedCsv(await fetcher(source,{headers:{Accept:'text/csv'},redirect:'error',signal:AbortSignal.timeout(30000)}));
    await progress?.('validate',kind);
    let rows;
    try{rows=projectCsv(csv,kind);}catch(error){throw Error('MoneyPuck '+kind+'.csv validation failed: '+(error instanceof Error?error.message:'unknown error'));}

    await progress?.('write-csv',kind);
    await bucket.put(prefix+'/'+kind+'.csv',csv);
    await progress?.('write-json',kind);
    await bucket.put(prefix+'/'+kind+'.json',JSON.stringify(rows));
    datasets[kind]={source,rows:rows.length,bytes:new TextEncoder().encode(csv).byteLength};
  }
  const manifest:Manifest={version:1,season,harvestedAt:now.toISOString(),prefix,datasets,...(origin?{origin}:{})};
  // Commit pointer last; a partial harvest can never replace the previous complete snapshot.
  await progress?.('publish',null);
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
  const attemptedAt=now.toISOString();
  await bucket.put(attemptKey,JSON.stringify({attemptedAt}));
  // Checkpoint only an accepted, budgeted attempt. Do not let telemetry
  // outages prevent an otherwise valid publication or disguise a failure.
  let phase:HarvestPhase='starting',dataset:Kind|null=null;
  const save=async(state:HarvestCheckpoint['state'],details:Pick<HarvestCheckpoint,'errorCode'|'httpStatus'>={})=>{
    const checkpoint:HarvestCheckpoint={version:1,attemptedAt,state,phase,dataset,...details};
    try{await bucket.put(checkpointKey,JSON.stringify(checkpoint));}
    catch{console.warn('MoneyPuck checkpoint write failed',phase);}
  };
  const progress:Progress=async(next,kind)=>{phase=next;dataset=kind;await save('running');};
  await progress('starting',null);
  try{
    const manifest=await harvest(bucket,fetcher,now,undefined,progress);
    phase='published';dataset=null;await save('published');
    return manifest;
  }catch(error){
    await save('failed',failureCode(error,phase));
    throw error; // retain real invocation failure and do not retry provider
  }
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
