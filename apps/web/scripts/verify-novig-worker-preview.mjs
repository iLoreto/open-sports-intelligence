// Use the versioned preview verified against the provider deployment bot in PR #213.
// Probe code is unchanged at its original build commit; no token, no URL supplied by request.
import {writeFile} from 'node:fs/promises';
const preview='https://2d5d2b06-open-sports-intelligence.iloreto97.workers.dev';
const probeSha='b045daddd95b066ec987170d70f0dccd9f177de3';
const response=await fetch(new URL('/api/markets/novig-contract',preview),{method:'POST',redirect:'error',signal:AbortSignal.timeout(65000)});
const body=await response.text();
if(body.length>128*1024)throw Error('Oversized preview response');
let data;
try{data=JSON.parse(body)}catch{throw Error('Preview returned non-JSON HTTP '+response.status)}
// Output is a limited projection produced by the fixed diagnostic; credentials,
// upstream raw bodies, order endpoints and arbitrary provider fields are excluded.
if(data.source!=='Novig production public API via Cloudflare preview Worker')throw Error('Unexpected preview contract HTTP '+response.status+' '+(typeof data.error==='string'?data.error.slice(0,160):'no diagnostic error'));
if(data.probeRevision!=='catalog-and-leagues')throw Error('Unexpected probe revision');
data.previewDeployment = {url:preview,commitSha:probeSha};
await writeFile('novig-worker-contract.json',JSON.stringify(data,null,2)+'\n');
console.log('Preview HTTP '+response.status+'; worker evidence '+JSON.stringify(data));
if(response.status!==200||data.verified!==true)throw Error('Novig Worker evidence gate failed');
