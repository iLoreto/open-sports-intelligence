import { harvestIfDue } from './index.ts';
import { readManifest, manifestKey, type WriteBucket } from '../moneypuck-core/data.ts';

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
  console.log(JSON.stringify(await seedInitial(bucket,assertNoHarvester),null,2));
}
