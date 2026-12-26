// No live credentials or provider data: test the real SDK in workerd.
// Locked Wrangler 4.156.0 bundles workerd with a maximum compatibility date
// of 2026-10-30. Production configuration is intentionally unchanged.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
const dir=await mkdtemp(join(process.cwd(),'.sports-oauth-test-'));
const origin='https://open-sports-intelligence.iloreto97.workers.dev';
let worker,logs='';
try{
 const probe=createServer();
 await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(0,'127.0.0.1',resolve);});
 const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
 await writeFile(join(dir,'wrangler.json'),JSON.stringify({name:'sports-oauth-local-test',main:'worker.mjs',compatibility_date:'2026-10-30',compatibility_flags:['global_fetch_strictly_public'],kv_namespaces:[{binding:'OAUTH_KV',id:'11111111111111111111111111111111'}]}));
 await writeFile(join(dir,'worker.mjs'),[
 "import web from '../worker/index.ts';",
 "const origin="+JSON.stringify(origin)+";",
 "export default {async fetch(req,env,ctx){",
 "const u=new URL(req.url);if(u.pathname==='/ready')return new Response('ready');",
 "return web.fetch(new Request(origin+u.pathname+u.search,req),{...env,MONEYPUCK_GATEWAY_ACCESS:'enabled',SPORTS_GITHUB_CLIENT_ID:'dummy-id',SPORTS_GITHUB_CLIENT_SECRET:'dummy-secret',MONEYPUCK_MCP:{callTool(){throw Error('Unauthorized provider invocation');}},ASSETS:{fetch(){return new Response('unexpected asset',{status:500});}}},ctx);",
 "}};"
 ].join('\n'));
 worker=spawn('npx',['--no-install','wrangler','dev','--config',join(dir,'wrangler.json'),'--local','--ip','127.0.0.1','--port',String(port),'--persist-to',join(dir,'state')],{detached:true,stdio:['ignore','pipe','pipe'],env:{...process.env,WRANGLER_SEND_METRICS:'false'}});
 worker.stdout.on('data',d=>{logs=(logs+d).slice(-16000);});worker.stderr.on('data',d=>{logs=(logs+d).slice(-16000);});
 const base='http://127.0.0.1:'+port;let ready=false;
 for(let i=0;i<120;i++){if(worker.exitCode!==null)break;try{const r=await fetch(base+'/ready',{signal:AbortSignal.timeout(1000)});if(r.ok&&await r.text()==='ready'){ready=true;break;}}catch{}await sleep(500);}
 assert.ok(ready,'workerd startup failed: '+logs);
 const submittedRequestId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
 const rpc=async(method,params={},auth,path='/mcp')=>{
 const r=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream','X-Sports-Request-Id':submittedRequestId,...(auth?{Authorization:auth,'X-Owner-Id':'6209829'}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(15000)});
 const correlationId=r.headers.get('X-Sports-Request-Id');assert.match(correlationId??'',/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);assert.notEqual(correlationId,submittedRequestId);
 return {status:r.status,challenge:r.headers.get('WWW-Authenticate'),body:await r.text()};};
 const anonymous=await rpc('tools/list');assert.equal(anonymous.status,401,anonymous.body);assert.match(anonymous.challenge??'',/Bearer/i);
 for(const name of ['get_scoreboard','moneypuck_get_dataset_status','get_health']){const denied=await rpc('tools/call',{name,arguments:{}});assert.equal(denied.status,401,denied.body);}
 const forged=await rpc('tools/list',{},'Bearer forged-token');assert.equal(forged.status,401,forged.body);
 const legacy=await rpc('tools/list',{},undefined,'/mcp/owner');assert.equal(legacy.status,404,legacy.body);
 const metadata=await fetch(base+'/.well-known/oauth-protected-resource/mcp',{signal:AbortSignal.timeout(10000)});assert.equal(metadata.status,200,await metadata.clone().text());assert.equal((await metadata.json()).resource,origin+'/mcp');
 const health=await fetch(base+'/health',{signal:AbortSignal.timeout(10000)});assert.deepEqual(await health.json(),{status:'ok'});
 console.log('workerd OAuth smoke: 8 scenarios passed');
}finally{if(worker?.pid){try{process.kill(-worker.pid,'SIGTERM');}catch{}await Promise.race([new Promise(resolve=>worker.once('exit',resolve)),sleep(3000)]);}await rm(dir,{recursive:true,force:true});}
