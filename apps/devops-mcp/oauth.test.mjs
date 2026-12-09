import test from 'node:test';
import assert from 'node:assert/strict';
import {ORIGIN,RESOURCE,owner,allowedClient,githubAuthorizeUrl,authHandler,apiHandler,createGateway} from './oauth-flow.mjs';
const worker=createGateway({fetch(){throw Error('Disabled gateway must never contact OAuth runtime')}});
const client={clientId:'https://chatgpt.com/oauth/client.json',redirectUri:'https://chatgpt.com/connector_platform_oauth_redirect',scope:['devops:read']};
const e={DEVOPS_ACCESS:'enabled',GITHUB_CLIENT_ID:'test-id',GITHUB_CLIENT_SECRET:'test-secret',GITHUB_READ_TOKEN:'read-token',OAUTH_KV:{}};
test('immutable owner identity and exact client/redirect',()=>{
 assert.equal(owner({id:6209829,login:'iLoreto'}),true);
 assert.equal(owner({id:99,login:'iLoreto'}),false);
 assert.equal(owner({id:6209829,login:'other'}),false);
 assert.equal(allowedClient(client),true);
 assert.equal(allowedClient({...client,redirectUri:'https://evil.example/'}),false);
 assert.equal(allowedClient({...client,clientId:'https://evil.example/client.json'}),false);
});
test('disabled or incomplete service is closed even for OAuth discovery',async()=>{
 for(const env of [{}, {...e,DEVOPS_ACCESS:'disabled'},{...e,OAUTH_KV:undefined}]){
  assert.equal((await worker.fetch(new Request(ORIGIN+'/.well-known/oauth-authorization-server'),env,{})).status,503);
  assert.equal((await worker.fetch(new Request(RESOURCE),env,{})).status,503);
 }
 assert.equal((await worker.fetch(new Request('https://evil.example/mcp'),e,{})).status,404);
});
test('upstream PKCE challenge never sends GitHub secret or verifier',async()=>{
 const v='a'.repeat(64),u=new URL(await githubAuthorizeUrl('server-bound-state',v,e));
 assert.equal(u.origin,'https://github.com');
 assert.equal(u.searchParams.get('redirect_uri'),ORIGIN+'/callback');
 assert.equal(u.searchParams.get('code_challenge_method'),'S256');
 assert.equal(u.searchParams.get('code_challenge').length,43);
 assert.equal(u.searchParams.get('scope'),'read:user');
 assert.equal(u.searchParams.get('state'),'server-bound-state');
 assert.equal(u.href.includes('test-secret'),false);assert.equal(u.href.includes(v),false);
});
test('consent screen escapes client metadata and rejects untrusted client',async()=>{
 const mock={parseAuthRequest:async()=>client,describeConsent:async()=>({clientName:'<script>alert(1)</script>',clientDomain:'chatgpt.com',redirectHost:'chatgpt.com'}),beginConsent:async()=>({handle:'test-handle',headers:new Headers({'X-Frame-Options':'DENY'})})};
 const r=await authHandler(new Request(ORIGIN+'/authorize'),{...e,OAUTH_PROVIDER:mock});
 assert.equal(r.status,200);assert.match(await r.text(),/&#60;script&#62;/);
 assert.equal((await authHandler(new Request(ORIGIN+'/authorize'),{...e,OAUTH_PROVIDER:{...mock,parseAuthRequest:async()=>({...client,redirectUri:'https://evil.example/'})}})).status,403);
});
test('missing or wrong owner grant never reaches repository service',async()=>{
 const req=()=>new Request(RESOURCE,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'ping'})});
 assert.equal((await apiHandler(req(),e,{})).status,403);
 assert.equal((await apiHandler(req(),e,{props:{ownerId:99},auth:{scope:['devops:read']}})).status,403);
 assert.equal((await apiHandler(req(),e,{props:{ownerId:6209829},auth:{scope:[]}})).status,403);
 const r=await apiHandler(req(),e,{props:{ownerId:6209829},auth:{scope:['devops:read']}});
 assert.equal(r.status,200);assert.deepEqual((await r.json()).result,{});
});
test('callback refuses mismatched client and unbound state without contacting GitHub',async()=>{
 const req=new Request(ORIGIN+'/callback?code=test&state=bad');
 const unexpected=()=>{throw Error('unexpected fetch')};
 const bad={...e,OAUTH_PROVIDER:{finishUpstream:async()=>{throw Error('state/cookie invalid')}}};
 assert.equal((await authHandler(req,bad,unexpected)).status,400);
 const mismatch={...e,OAUTH_PROVIDER:{finishUpstream:async()=>({request:{...client,clientId:'https://evil.example/client.json'},data:{verifier:'v'},headers:new Headers()})}};
 assert.equal((await authHandler(req,mismatch,unexpected)).status,403);
});
test('public health contains readiness only, never credentials',async()=>{
 const r=await worker.fetch(new Request(ORIGIN+'/health'),e,{});
 const j=await r.json();assert.deepEqual(j,{service:'iloreto-devops-mcp',configured:true,writesEnabled:false,metadataWritesEnabled:false});
});
