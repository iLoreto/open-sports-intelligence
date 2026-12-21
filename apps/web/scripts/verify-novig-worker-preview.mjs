// Read exactly the deployment preview advertised for this PR head. The GitHub token
// is sent only to api.github.com, never Cloudflare or Novig.
import {writeFile} from 'node:fs/promises';
const {GITHUB_TOKEN:GITHUB_TOKEN,GITHUB_REPOSITORY:repo,PR_NUMBER:pr,HEAD_SHA:sha}=process.env;
if(!GITHUB_TOKEN||repo!=='iLoreto/open-sports-intelligence'||!/^\d+$/.test(pr??'')||!/^[a-f0-9]{40}$/.test(sha??''))throw Error('Invalid CI context');
const previewPattern=/^https:\/\/[0-9a-f]{8}-open-sports-intelligence\.iloreto97\.workers\.dev\/?$/;
let preview;
for(let i=0;i<30;i++){
 const r=await fetch('https://api.github.com/repos/'+repo+'/issues/'+pr+'/comments?per_page=100',
   {headers:{Authorization:'Bearer '+GITHUB_TOKEN,Accept:'application/vnd.github+json'},redirect:'error',signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw Error('GitHub comment lookup HTTP '+r.status);
 for(const c of await r.json()){
   if(c.user?.login!=='cloudflare-workers-and-pages[bot]')continue;
   const m=(c.body??'').match(/\[cloudflare-bot-data\]: #([A-Za-z0-9+/=]+)/);
   if(!m)continue;
   try{
    const payload=JSON.parse(Buffer.from(m[1],'base64').toString('utf8'));
    if(payload.worker_name!=='open-sports-intelligence')continue;
    for(const row of payload.rows??[]){
     if(row.commit_sha!==sha||row.status!=='Deployed')continue;
     preview=(row.deployment_urls??[]).find(u=>typeof u==='string'&&previewPattern.test(u));
    }
   }catch{ /* ignore malformed metadata; never use unvalidated URL */ }
 }
 if(preview)break;
 await new Promise(r=>setTimeout(r,10000));
}
if(!preview)throw Error('Exact-head Cloudflare preview URL not available');
const response=await fetch(new URL('/api/markets/novig-contract',preview),{method:'POST',redirect:'error',signal:AbortSignal.timeout(65000)});
const body=await response.text();
if(body.length>128*1024)throw Error('Oversized preview response');
let data;
try{data=JSON.parse(body)}catch{throw Error('Preview returned non-JSON HTTP '+response.status)}
// Output is a limited projection produced by the fixed diagnostic; credentials,
// upstream raw bodies, order endpoints and arbitrary provider fields are excluded.
if(data.source!=='Novig production public API via Cloudflare preview Worker')throw Error('Unexpected preview contract HTTP '+response.status);
await writeFile('novig-worker-contract.json',JSON.stringify(data,null,2)+'\n');
console.log('Preview HTTP '+response.status+'; worker evidence '+JSON.stringify(data));
if(response.status!==200||data.verified!==true)throw Error('Novig Worker evidence gate failed');
