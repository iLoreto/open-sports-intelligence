// Use the versioned preview verified against the provider deployment bot in PR #213.
// Probe code is unchanged at its original build commit; no token, no URL supplied by request.
import {writeFile} from 'node:fs/promises';
const preview='https://3abf3e66-open-sports-intelligence.iloreto97.workers.dev';
const probeSha='92ab073a9ef6f657fd02d5d7921c3f1ca74435e1';
const response=await fetch(new URL('/api/markets/novig-contract',preview),{method:'POST',redirect:'error',signal:AbortSignal.timeout(65000)});
const body=await response.text();
if(body.length>128*1024)throw Error('Oversized preview response');
let data;
try{data=JSON.parse(body)}catch{throw Error('Preview returned non-JSON HTTP '+response.status)}
// Output is a limited projection produced by the fixed diagnostic; credentials,
// upstream raw bodies, order endpoints and arbitrary provider fields are excluded.
if(data.source!=='Novig production public API via Cloudflare preview Worker')throw Error('Unexpected preview contract HTTP '+response.status+' '+(typeof data.error==='string'?data.error.slice(0,160):'no diagnostic error'));
data.previewDeployment = {url:preview,commitSha:probeSha};
await writeFile('novig-worker-contract.json',JSON.stringify(data,null,2)+'\n');
console.log('Preview HTTP '+response.status+'; worker evidence '+JSON.stringify(data));
if(response.status!==200||data.verified!==true)throw Error('Novig Worker evidence gate failed');
