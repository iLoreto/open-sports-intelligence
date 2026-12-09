import test from 'node:test';
import assert from 'node:assert/strict';
import {handle} from './index.mjs';
const resource='https://devops.example.test/mcp',issuer='https://identity.example.test',head='a'.repeat(40),name='fix/merged';
const env={DEVOPS_ACCESS:'enabled',RESOURCE_URL:resource,OAUTH_ISSUER:issuer,OAUTH_INTROSPECTION_URL:issuer+'/introspect',OAUTH_INTROSPECTION_CLIENT_ID:'resource-client',OAUTH_INTROSPECTION_SECRET:'test-secret',OWNER_SUB:'owner',GITHUB_READ_TOKEN:'read-token',GITHUB_ACTIONS_TOKEN:'actions-token',GITHUB_METADATA_TOKEN:'metadata-token'};
const token={active:true,iss:issuer,sub:'owner',aud:resource,exp:Math.floor(Date.now()/1000)+3600,scope:'devops:read devops:write'};
const reply=(body,status=200)=>status===204?new Response(null,{status}):Response.json(body,{status});
function fixture({claims={},ahead=0,protectedBranch=false,prs=[],tip=head,providerError=0,description='old',approvalGate=true}={}){
 const calls=[];
 const fetcher=async(url,init={})=>{
  calls.push({url:String(url),method:init.method??'GET',auth:new Headers(init.headers).get('Authorization'),body:init.body});
  const u=new URL(url);
  if(u.hostname==='identity.example.test')return reply({...token,...claims});
  if(providerError)return reply({},providerError);
  if(u.pathname.endsWith('/dispatches'))return reply(null,204);
  if(init.method==='PATCH')return reply({description:JSON.parse(init.body).description});
  if(u.pathname.endsWith('/branches'))return reply([{name,protected:false,commit:{sha:head}}]);
  if(u.pathname.includes('/branches/'))return reply({name,protected:protectedBranch,commit:{sha:tip}});
  if(u.pathname.includes('/compare/'))return reply({ahead_by:ahead,behind_by:2,status:ahead?'diverged':'behind'});
  if(u.pathname.endsWith('/pulls'))return reply(prs);
  if(u.pathname.endsWith('/environments/devops-owner'))return reply({protection_rules:approvalGate?[{type:'required_reviewers',prevent_self_review:false,reviewers:[{type:'User',reviewer:{login:'iLoreto'}}]}]:[]});
  if(u.pathname.endsWith('/deployments'))return reply([]);
  if(u.pathname.endsWith('/api/health'))return reply({backgroundScanning:false});
  if(u.pathname==='/mcp')return reply({jsonrpc:'2.0',id:1,result:{content:[{type:'text',text:JSON.stringify({source:'https://espn.example.test',fetchedAt:'2026-12-09T20:00:00Z',data:{events:[{id:'1'}]}})}],isError:false}});
  return reply({default_branch:'main',description});
 };
 return {calls,fetcher};
}
async function rpc(method,params={},f=fixture(),e=env,bearer='access-token'){
 const r=await handle(new Request(resource,{method:'POST',headers:{'Content-Type':'application/json',...(bearer?{Authorization:'Bearer '+bearer}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}),e,f.fetcher);
 const j=await r.json();return {status:r.status,challenge:r.headers.get('WWW-Authenticate'),json:j,value:j.result?.content?.[0]?JSON.parse(j.result.content[0].text):null};
}
const call=(name,args={},f=fixture(),e=env)=>rpc('tools/call',{name,arguments:args},f,e);
const enabled={...env,DEVOPS_WRITES:'enabled'};
const deletion={branch:name,expected_sha:head,confirmation:'DELETE '+name+' AT '+head};
test('disabled by default and OAuth metadata',async()=>{
 const f=fixture();assert.equal((await rpc('ping',{},f,{...env,DEVOPS_ACCESS:'disabled'})).status,503);
 assert.equal(f.calls.length,0);
 const r=await handle(new Request('https://devops.example.test/.well-known/oauth-protected-resource/mcp'),env,f.fetcher);
 assert.equal((await r.json()).resource,resource);assert.equal(f.calls.length,0);
});
test('missing token challenges; invalid owner, issuer, audience, expiry, inactive and nbf fail closed',async()=>{
 const f=fixture();const r=await rpc('ping',{},f,env,'');assert.equal(r.status,401);assert.match(r.challenge,/resource_metadata/);assert.equal(f.calls.length,0);
 for(const claims of [{sub:'other'},{iss:'https://wrong.test'},{aud:'https://other.test/mcp'},{exp:1},{active:false},{nbf:Math.floor(Date.now()/1000)+10000}]){
  const bad=fixture({claims});assert.equal((await rpc('ping',{},bad)).status,401);assert.equal(bad.calls.length,1);
 }
});
test('read/write scopes and tool discovery',async()=>{
 const f=fixture({claims:{scope:'devops:read'}});const r=await rpc('tools/list',{},f);
 assert.equal(r.json.result.tools.length,7);assert.equal(r.json.result.tools.find(t=>t.name==='delete_branch').annotations.destructiveHint,true);
 assert.equal((await call('delete_branch',deletion,f,enabled)).status,403);
 assert.equal(f.calls.filter(x=>x.url.includes('api.github.com')).length,0);
 const init=await rpc('initialize',{protocolVersion:'2025-11-25'});assert.equal(init.json.result.protocolVersion,'2025-11-25');
});
test('lists branches, compares and plans merged branch',async()=>{
 const f=fixture();assert.equal((await call('list_branches',{},f)).value.branches[0].branch,name);
 assert.equal((await call('compare_branches',{branch:name},f)).value.ahead_by,0);
 const p=(await call('plan_branch_deletion',{branch:name},f)).value;assert.equal(p.eligible,true);assert.equal(p.confirmation,deletion.confirmation);
});
test('default, protected, divergent, open PR and stale SHA never dispatch',async()=>{
 for(const [args,opts] of [[{...deletion,branch:'main',confirmation:'DELETE main AT '+head},{}],[{...deletion,branch:'master',confirmation:'DELETE master AT '+head},{}],[deletion,{protectedBranch:true}],[deletion,{ahead:1}],[deletion,{prs:[{}]}],[deletion,{tip:'b'.repeat(40)}],[{...deletion,confirmation:'yes'},{}]]){
  const f=fixture(opts);assert.equal((await call('delete_branch',args,f,enabled)).json.result.isError,true);assert.equal(f.calls.some(x=>x.url.endsWith('/dispatches')),false);
 }
});
test('writes disabled and missing dedicated token fail closed',async()=>{
 for(const e of [env,{...enabled,GITHUB_ACTIONS_TOKEN:undefined}]){const f=fixture();assert.equal((await call('delete_branch',deletion,f,e)).json.result.isError,true);assert.equal(f.calls.some(x=>x.method==='POST'&&x.url.includes('api.github.com')),false);}
});
test('missing environment approval rule blocks dispatch',async()=>{const f=fixture({approvalGate:false});assert.equal((await call('delete_branch',deletion,f,enabled)).value.error,'Owner approval environment not configured');assert.equal(f.calls.some(x=>x.url.endsWith('/dispatches')),false);});
test('approved exact deletion dispatches one workflow but does not claim deletion',async()=>{
 const f=fixture();const r=await call('delete_branch',deletion,f,enabled);
 assert.equal(r.value.state,'dispatched');assert.equal(r.value.deleted,false);
 const writes=f.calls.filter(x=>x.url.includes('api.github.com')&&x.method!=='GET');assert.equal(writes.length,1);assert.equal(writes[0].auth,'Bearer actions-token');assert.equal(JSON.parse(writes[0].body).inputs.expected_sha,head);
});
test('description writes separately enabled, compare old and use dedicated token',async()=>{
 const a={expected_description:'old',description:'new',confirmation:'UPDATE DESCRIPTION TO new'},e={...enabled,DEVOPS_METADATA_WRITES:'enabled'};
 const bad=fixture({description:'changed'});assert.equal((await call('update_repository_description',a,bad,e)).json.result.isError,true);assert.equal(bad.calls.some(x=>x.method==='PATCH'),false);
 const f=fixture();assert.equal((await call('update_repository_description',a,f,e)).value.updated,true);assert.equal(f.calls.find(x=>x.method==='PATCH').auth,'Bearer metadata-token');
});
test('deployment coverage and fixed live smoke route',async()=>{
 assert.deepEqual((await call('get_deployment_status')).value.deployments,[]);
 const f=fixture();assert.equal((await call('run_smoke_tests',{league:'champions',date:'20261209'},f)).value.mcp.events,1);
 assert.equal((await call('run_smoke_tests',{league:'champions',date:'20260230'})).json.result.isError,true);
});
test('invalid args and sanitized upstream failure',async()=>{
 assert.equal((await call('list_branches',{url:'https://evil.test'})).json.error.code,-32602);
 const f=fixture({providerError:502});const r=await call('list_branches',{},f);assert.equal(r.value.error,'GitHub HTTP 502');assert.doesNotMatch(JSON.stringify(r.json),/read-token|test-secret/);
});
