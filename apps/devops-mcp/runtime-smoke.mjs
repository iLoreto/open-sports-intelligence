// Local workerd smoke test: use dummy credentials and loopback upstreams only.
// This exercises the actual Workers fetch API, not just Node mocks or bundling.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

const config=JSON.parse(await readFile('wrangler.jsonc','utf8'));
const dir=await mkdtemp(join(process.cwd(),'.runtime-smoke-'));
let leaked=0,tokenCalls=0,profileCalls=0,worker,logs='';
const upstream=createServer(async(req,res)=>{
 const path=new URL(req.url,'http://127.0.0.1').pathname;
 for await(const chunk of req) { /* drain dummy request */ }
 if(path==='/leak'){leaked++;res.writeHead(500).end();return;}
 if(path.startsWith('/token/')){
  tokenCalls++;
  if(path.endsWith('/token-redirect')){res.writeHead(307,{Location:'/leak'}).end();return;}
  res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({access_token:'dummy-token'}));return;
 }
 if(path.startsWith('/profile/')){
  profileCalls++;
  if(path.endsWith('/profile-redirect')){res.writeHead(302,{Location:'/leak'}).end();return;}
  res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({id:6209829,login:'iLoreto'}));return;
 }
 res.writeHead(404).end();
});
try{
 await new Promise((resolve,reject)=>{upstream.once('error',reject);upstream.listen(0,'127.0.0.1',resolve);});
 const base='http://127.0.0.1:'+upstream.address().port;
 const portProbe=createServer();
 await new Promise((resolve,reject)=>{portProbe.once('error',reject);portProbe.listen(0,'127.0.0.1',resolve);});
 const port=portProbe.address().port;
 await new Promise(resolve=>portProbe.close(resolve));
 await writeFile(join(dir,'wrangler.json'),JSON.stringify({
  name:'iloreto-devops-runtime-smoke',main:'worker.mjs',
  compatibility_date:config.compatibility_date,compatibility_flags:config.compatibility_flags
 }));
 await writeFile(join(dir,'worker.mjs'),[
  "import {upstreamIdentity} from '../oauth-flow.mjs';",
  "const base="+JSON.stringify(base)+";",
  "export default {async fetch(req){",
  "const mode=new URL(req.url).pathname.slice(1);",
  "if(mode==='ready')return new Response('ready');",
  "if(!['success','token-redirect','profile-redirect'].includes(mode))return new Response('not found',{status:404});",
  "try {const identity=await upstreamIdentity('dummy-code','dummy-verifier',{GITHUB_CLIENT_ID:'dummy-id',GITHUB_CLIENT_SECRET:'dummy-secret'},(url,init)=>fetch(base+(url.includes('access_token')?'/token/':'/profile/')+mode,init));return Response.json({id:identity.id,login:identity.login});}",
  "catch(err){return Response.json({stage:err.stage,reason:err.reason},{status:400});}",
  "}};"
 ].join('\n'));
 worker=spawn('npm',['exec','--yes','--package=wrangler@4.68.0','--','wrangler','dev','--config',join(dir,'wrangler.json'),'--local','--ip','127.0.0.1','--port',String(port)],{detached:true,stdio:['ignore','pipe','pipe'],env:{...process.env,WRANGLER_SEND_METRICS:'false'}});
 worker.stdout.on('data',d=>{logs=(logs+d).slice(-16000);});
 worker.stderr.on('data',d=>{logs=(logs+d).slice(-16000);});
 let ready=false;
 for(let i=0;i<120;i++){
  if(worker.exitCode!==null)break;
  try{const r=await fetch('http://127.0.0.1:'+port+'/ready',{signal:AbortSignal.timeout(1000)});if(r.ok&&await r.text()==='ready'){ready=true;break;}}catch{}
  await sleep(500);
 }
 assert.ok(ready,'local workerd did not become ready: '+logs);
 const request=async mode=>{const r=await fetch('http://127.0.0.1:'+port+'/'+mode,{signal:AbortSignal.timeout(15000)});return {status:r.status,body:await r.json()};};
 assert.deepEqual(await request('success'),{status:200,body:{id:6209829,login:'iLoreto'}});
 assert.deepEqual(await request('token-redirect'),{status:400,body:{stage:'github_token_exchange',reason:'unexpected_redirect'}});
 assert.deepEqual(await request('profile-redirect'),{status:400,body:{stage:'github_profile',reason:'unexpected_redirect'}});
 assert.equal(tokenCalls,3);assert.equal(profileCalls,2);assert.equal(leaked,0);
 console.log('workerd OAuth transport: 3/3 scenarios passed; 0 requests to redirect destination');
}finally{
 if(worker?.pid){try{process.kill(-worker.pid,'SIGTERM');}catch{}}
 upstream.closeAllConnections();
 await new Promise(resolve=>upstream.close(resolve));
 await rm(dir,{recursive:true,force:true});
}
