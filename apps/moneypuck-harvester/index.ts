import { kinds, sourceUrl, seasonFor, projectCsv, manifestKey, type Manifest, type WriteBucket } from '../moneypuck-core/data.ts';
type Env={DATASETS:WriteBucket};
const maxBytes=20*1024*1024;
async function boundedCsv(response:Response):Promise<string>{
  if(!response.ok||!response.body)throw Error('MoneyPuck HTTP '+response.status);
  const reader=response.body.getReader(),decoder=new TextDecoder();let bytes=0,text='';
  try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>maxBytes){await reader.cancel();throw Error('CSV exceeds size limit');}text+=decoder.decode(value,{stream:true});}return text+decoder.decode();}finally{reader.releaseLock();}
}
export async function harvest(bucket:WriteBucket,fetcher:typeof fetch=fetch,now=new Date()):Promise<Manifest>{
  const season=seasonFor(now),prefix='snapshots/'+season+'/'+crypto.randomUUID();
  const datasets={} as Manifest['datasets'];
  for(const kind of kinds){
    const source=sourceUrl(season,kind);
    const csv=await boundedCsv(await fetcher(source,{headers:{Accept:'text/csv'},redirect:'error',signal:AbortSignal.timeout(30000)}));
    const rows=projectCsv(csv,kind);
    await bucket.put(prefix+'/'+kind+'.csv',csv);
    await bucket.put(prefix+'/'+kind+'.json',JSON.stringify(rows));
    datasets[kind]={source,rows:rows.length,bytes:new TextEncoder().encode(csv).byteLength};
  }
  const manifest:Manifest={version:1,season,harvestedAt:now.toISOString(),prefix,datasets};
  // Commit pointer last; a partial harvest can never replace the previous complete snapshot.
  await bucket.put(manifestKey,JSON.stringify(manifest));
  return manifest;
}
export default {
  async scheduled(event:{scheduledTime:number},env:Env){await harvest(env.DATASETS,fetch,new Date(event.scheduledTime));},
  fetch(){return new Response('Not found',{status:404});}
};
