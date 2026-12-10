import { harvest, harvestIfDue } from './index.ts';
import { readManifest, manifestKey, kinds, sourceUrl, seasonFor, parseCsv, projectCsv, type WriteBucket } from '../moneypuck-core/data.ts';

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

// Operator-staged data is not a provider refresh. Keep the provider attempt
// marker untouched; validate all CSVs before writing any snapshot.
export const recoveryKey='moneypuck-recovery.json';
export async function recoverInitial(bucket:WriteBucket,assertNoHarvester:()=>Promise<void>,now=new Date()){
  if(await bucket.get(manifestKey)){
    const manifest=await readManifest(bucket);
    if(manifest.origin!=='offline-import')throw Error('Refusing to replace a provider snapshot');
    return {status:'already-recovered',manifest};
  }
  await assertNoHarvester();
  const season=seasonFor(now);
  const object=await bucket.get(recoveryKey);
  if(!object)throw Error('Missing '+recoveryKey);
  const raw=await object.text();
  if(new TextEncoder().encode(raw).byteLength>90*1024*1024)throw Error('Recovery bundle exceeds size limit');
  if(!raw.trim())throw Error('Recovery bundle '+recoveryKey+' is empty; stage a non-empty UTF-8 JSON bundle in the private R2 bucket');
  let bundle;
  try{bundle=JSON.parse(raw);}
  catch{throw Error('Recovery bundle '+recoveryKey+' is not valid JSON; check and restage the private R2 object');}
  if(bundle?.version!==1||bundle.season!==season||!bundle.datasets||typeof bundle.datasets!=='object'||Array.isArray(bundle.datasets)||Object.keys(bundle.datasets).length!==kinds.length)throw Error('Invalid recovery bundle or season');
  const files=new Map<string,string>();
  for(const kind of kinds){
    const csv=bundle.datasets[kind];
    if(typeof csv!=='string'||new TextEncoder().encode(csv).byteLength>20*1024*1024)throw Error('Missing or oversized recovery '+kind+'.csv');
    const records=parseCsv(csv),header=records.shift();
    const index=header?.indexOf('season')??-1;
    if(index<0||!records.length||records.some(row=>row[index]!==String(season)))throw Error('Recovery '+kind+' season mismatch');
    projectCsv(csv,kind);
    files.set(sourceUrl(season,kind),csv);
  }
  const offline:typeof fetch=async input=>{
    const csv=files.get(String(input));
    if(csv===undefined)throw Error('Unexpected offline source');
    return new Response(csv);
  };
  return {status:'recovered',manifest:await harvest(bucket,offline,now,'offline-import')};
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
  return {bucket,assertNoHarvester};
}
if(import.meta.main){
  const {bucket,assertNoHarvester}=cloudflareSeedAdapter(process.env.CLOUDFLARE_ACCOUNT_ID??'',process.env.CLOUDFLARE_API_TOKEN??'');
  const result=process.argv.includes('--recover')?await recoverInitial(bucket,assertNoHarvester):await seedInitial(bucket,assertNoHarvester);
  console.log(JSON.stringify(result,null,2));
}
