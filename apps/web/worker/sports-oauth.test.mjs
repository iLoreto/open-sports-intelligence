import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ORIGIN,RESOURCE,owner,allowedClient,githubAuthorizeUrl,authHandler,apiHandler,createGateway,upstreamIdentity} from './sports-oauth-flow.mjs';
const worker=createGateway({fetch(){throw Error('Disabled gateway must never contact OAuth runtime')}});
const client={clientId:'https://chatgpt.com/oauth/client.json',redirectUri:'https://chatgpt.com/connector_platform_oauth_redirect',scope:['sports:read']};
const validAuth={scope:['sports:read'],userId:'6209829',clientId:client.clientId,audience:RESOURCE};
const e={MONEYPUCK_GATEWAY_ACCESS:'enabled',SPORTS_GITHUB_CLIENT_ID:'test-id',SPORTS_GITHUB_CLIENT_SECRET:'test-secret',MONEYPUCK_MCP:{callTool:async()=>JSON.stringify({content:[{type:'text',text:'{"stale":true}'}],isError:false})},OAUTH_KV:{}};
test('immutable owner identity and exact client/redirect',()=>{
 assert.equal(owner({id:6209829,login:'iLoreto'}),true);
 assert.equal(owner({id:99,login:'iLoreto'}),false);
 assert.equal(owner({id:6209829,login:'other'}),false);
 assert.equal(allowedClient(client),true);
 assert.equal(allowedClient({...client,redirectUri:'https://evil.example/'}),false);
 assert.equal(allowedClient({...client,clientId:'https://evil.example/client.json'}),false);
});
test('deployment preserves operator-managed gateway flag instead of declaring a conflicting default',()=>{
 const config=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
 assert.equal(config.keep_vars,true);
 assert.equal(Object.hasOwn(config.vars??{},'MONEYPUCK_GATEWAY_ACCESS'),false);
 assert.equal(Object.hasOwn(config.vars??{},'SPORTS_FREE_ACCESS'),false);
 assert.deepEqual(config.ratelimits.map(x=>[x.name,x.simple.limit,x.simple.period]),[
  ['SPORTS_FREE_USER_LIMIT',12,60],['SPORTS_FREE_SERVICE_LIMIT',60,60]
 ]);
 assert.equal(new Set(config.ratelimits.map(x=>x.namespace_id)).size,2);
});
test('disabled or incomplete service is closed even for OAuth discovery',async()=>{
 for(const env of [{}, {...e,MONEYPUCK_GATEWAY_ACCESS:undefined}, {...e,MONEYPUCK_GATEWAY_ACCESS:'disabled'}, {...e,SPORTS_GITHUB_CLIENT_ID:undefined}, {...e,SPORTS_GITHUB_CLIENT_SECRET:undefined}, {...e,MONEYPUCK_MCP:undefined}, {...e,OAUTH_KV:undefined}]){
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
test('missing or wrong owner grant never reaches MoneyPuck service',async()=>{
 const req=()=>new Request(RESOURCE,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});
 assert.equal((await apiHandler(req(),e,{})).status,403);
 assert.equal((await apiHandler(req(),e,{props:{ownerId:99},auth:validAuth})).status,403);
 assert.equal((await apiHandler(req(),e,{props:{ownerId:6209829},auth:{...validAuth,scope:[]}})).status,403);
 for(const auth of [{...validAuth,userId:'99'},{...validAuth,clientId:'other'},{...validAuth,audience:ORIGIN+'/mcp/owner'}]){
  assert.equal((await apiHandler(req(),e,{props:{ownerId:6209829},auth})).status,403);
 }
 const r=await apiHandler(req(),e,{props:{ownerId:6209829},auth:validAuth});
 assert.equal(r.status,200);
 const listed=(await r.json()).result.tools;
 assert.equal(listed.length,22);
 assert.ok(listed.some(tool=>tool.name==='scan_markets'));
 assert.equal(new Set(listed.map(tool=>tool.name)).size,22);
 assert.deepEqual(listed.filter(tool=>!tool.annotations.readOnlyHint).map(tool=>tool.name),['get_ufcstats_fighter']);
 for(const tool of listed){
  assert.deepEqual(tool._meta.securitySchemes,[{type:'oauth2',scopes:['sports:read']}]);
  assert.equal(tool.annotations.readOnlyHint,tool.name!=='get_ufcstats_fighter');
  assert.equal(tool.annotations.destructiveHint,false);
 }
 // Missing private binding may limit the internal listing, but never expose a no-auth scheme.
 const {handleMcp}=await import('./mcp.ts');
 const subset=await handleMcp(req(),fetch,{},true);
 const seven=(await subset.json()).result.tools;assert.equal(seven.length,12);
 for(const tool of seven)assert.deepEqual(tool._meta.securitySchemes,[{type:'oauth2',scopes:['sports:read']}]);
});
test('callback refuses mismatched client and unbound state without contacting GitHub',async()=>{
 const req=new Request(ORIGIN+'/callback?code=test&state=bad');
 const unexpected=()=>{throw Error('unexpected fetch')};
 const bad={...e,OAUTH_PROVIDER:{finishUpstream:async()=>{throw Error('state/cookie invalid')}}};
 assert.equal((await authHandler(req,bad,unexpected)).status,400);
 const mismatch={...e,OAUTH_PROVIDER:{finishUpstream:async()=>({request:{...client,clientId:'https://evil.example/client.json'},data:{verifier:'v'},headers:new Headers()})}};
 assert.equal((await authHandler(req,mismatch,unexpected)).status,403);
});
test('canonical MCP fails closed, legacy path is gone, public health returns no provider data',async()=>{
 const {default:web}=await import('./index.ts');
 const env={...e,ASSETS:{fetch:async()=>new Response('asset')}};
 const req=(path,method='tools/list')=>new Request(ORIGIN+path,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer forged','X-Owner-Id':'6209829'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:{name:'get_scoreboard',arguments:{league:'nhl',date:'20261209'}}})});
 for(const path of ['/mcp','/mcp/owner','/mcp/unknown']){
  const blocked=await web.fetch(req(path),{...env,MONEYPUCK_GATEWAY_ACCESS:'disabled'});
  assert.equal(blocked.status,path==='/mcp'?503:404);
 }
 const health=await web.fetch(new Request(ORIGIN+'/health'),env);
 assert.deepEqual(await health.json(),{status:'ok'});
});
// Real SDK challenge tests run in workerd: sports-oauth-runtime.mjs.
test('no direct transport access or forged identity can reach ESPN or MoneyPuck',async t=>{
 const {handleMcp}=await import('./mcp.ts');const upstream=t.mock.method(globalThis,'fetch',async()=>{throw Error('unauthorized upstream');});
 let calls=0;const env={...e,MONEYPUCK_MCP:{callTool:async()=>{calls++;throw Error('unauthorized provider');}}};
 for(const name of ['get_scoreboard','moneypuck_get_dataset_status','get_health']){
  const req=()=>new Request(RESOURCE,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer forged','X-Owner-Id':'6209829'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{}}})});
  assert.equal((await handleMcp(req(),fetch,env)).status,401);
  assert.equal((await apiHandler(req(),env,{})).status,403);
 }
 assert.equal(upstream.mock.callCount(),0);assert.equal(calls,0);
});
test('verified owner context can call MoneyPuck but wrong context never invokes the binding',async()=>{
 let calls=0;
 const env={...e,MONEYPUCK_MCP:{callTool:async(name,args)=>{calls++;assert.equal(name,'get_dataset_status');assert.deepEqual(args,{});return JSON.stringify({content:[{type:'text',text:'{"stale":true}'}],isError:false});}}};
 const req=()=>new Request(RESOURCE,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'moneypuck_get_dataset_status',arguments:{}}})});
 assert.equal((await apiHandler(req(),env,{props:{ownerId:6209829},auth:{...validAuth,scope:[]}})).status,403);
 assert.equal(calls,0);
 const r=await apiHandler(req(),env,{props:{ownerId:6209829},auth:validAuth});assert.equal(r.status,200);assert.equal((await r.json()).result.isError,false);assert.equal(calls,1);
});

test('consent POST permits only the expected OAuth redirect origins and preserves browser binding',async()=>{
 const cookies=new Headers({'Set-Cookie':'__Host-oauth-consent-test=; Path=/; Secure; HttpOnly; Max-Age=0'});
 let upstreamCalls=0;
 const oauth={
  parseAuthRequest:async()=>client,
  describeConsent:async()=>({clientName:'ChatGPT',clientDomain:'chatgpt.com',redirectHost:'chatgpt.com'}),
  beginConsent:async()=>({handle:'test-handle',headers:new Headers({'X-Frame-Options':'DENY'})}),
  approveConsent:async(req,handle)=>{assert.equal(handle,'test-handle');return {request:client,headers:cookies};},
  beginUpstream:async(request,options)=>{upstreamCalls++;assert.equal(request,client);assert.equal(options.headers,cookies);assert.equal(options.data.verifier.length,64);options.headers.append('Set-Cookie','__Host-oauth-upstream-test=binding; Path=/; Secure; HttpOnly');return {state:'upstream-state',headers:options.headers};}
 };
 const env={...e,OAUTH_PROVIDER:oauth};
 const get=await authHandler(new Request(ORIGIN+'/authorize'),env);
 assert.equal(get.headers.get('Content-Security-Policy'),"default-src 'none'; form-action 'self' https://github.com https://chatgpt.com; frame-ancestors 'none'; base-uri 'none'");
 assert.match(await get.text(),/<form action="\/authorize" method="post">/);
 const post=await authHandler(new Request(ORIGIN+'/authorize',{method:'POST',body:new URLSearchParams({handle:'test-handle',decision:'approve'})}),env);
 assert.equal(post.status,303);
 const location=new URL(post.headers.get('Location'));
 assert.equal(location.origin,'https://github.com');
 assert.equal(location.pathname,'/login/oauth/authorize');
 assert.equal(location.searchParams.get('state'),'upstream-state');
 assert.equal(location.searchParams.get('redirect_uri'),ORIGIN+'/callback');
 assert.match(post.headers.get('Set-Cookie'),/__Host-oauth-upstream-test=binding/);
 assert.equal(upstreamCalls,1);
});
test('denied consent redirects only via library response and never starts GitHub',async()=>{
 const headers=new Headers({Location:'https://chatgpt.com/connector_platform_oauth_redirect?error=access_denied'});
 const oauth={denyConsent:async()=>({headers}),beginUpstream:async()=>{throw Error('must not start upstream')}};
 const r=await authHandler(new Request(ORIGIN+'/authorize',{method:'POST',body:new URLSearchParams({handle:'test-handle',decision:'deny'})}),{...e,OAUTH_PROVIDER:oauth});
 assert.equal(r.status,303);
 assert.equal(new URL(r.headers.get('Location')).origin,'https://chatgpt.com');
});
test('failed or replayed consent reports stage without exposing secrets',async()=>{
 const oauth={approveConsent:async()=>{throw Error('sensitive test secret');},beginUpstream:async()=>{throw Error('must not start upstream')}};
 const r=await authHandler(new Request(ORIGIN+'/authorize',{method:'POST',body:new URLSearchParams({handle:'test-handle',decision:'approve'})}),{...e,OAUTH_PROVIDER:oauth});
 assert.equal(r.status,400);
 const body=await r.text();assert.match(body,/approve_consent/);assert.doesNotMatch(body,/sensitive test secret|test-handle/);
});

function callbackFixture(){
 let grants=0;
 const oauth={finishUpstream:async()=>({request:client,data:{verifier:'a'.repeat(64)},headers:new Headers()}),completeAuthorization:async(opts)=>{grants++;assert.equal(opts.userId,'6209829');assert.deepEqual(opts.props,{ownerId:6209829});assert.deepEqual(opts.scope,['sports:read']);return {redirectTo:'https://chatgpt.com/connector_platform_oauth_redirect?code=downstream-test'};}};
 return {env:{...e,OAUTH_PROVIDER:oauth},grants:()=>grants,request:()=>new Request(ORIGIN+'/callback?code=upstream-test&state=upstream-state')};
}
test('GitHub identity exchange succeeds with explicit form encoding and trimmed credentials',async()=>{
 const fixture=callbackFixture();let calls=0;
 const result=await authHandler(fixture.request(),{...fixture.env,SPORTS_GITHUB_CLIENT_ID:' test-id ',SPORTS_GITHUB_CLIENT_SECRET:'test-secret\n'},async(url,init)=>{
  calls++;
  assert.equal(init.redirect,'manual');
  if(calls===1){
   assert.equal(url,'https://github.com/login/oauth/access_token');
   assert.equal(init.method,'POST');
   assert.equal(init.headers['Content-Type'],'application/x-www-form-urlencoded');
   assert.equal(typeof init.body,'string');
   const fields=new URLSearchParams(init.body);
   assert.equal(fields.get('client_id'),'test-id');assert.equal(fields.get('client_secret'),'test-secret');
   assert.equal(fields.get('redirect_uri'),ORIGIN+'/callback');assert.equal(fields.get('code'),'upstream-test');assert.equal(fields.get('code_verifier'),'a'.repeat(64));
   return Response.json({access_token:'github-test-token'});
  }
  assert.equal(url,'https://api.github.com/user');assert.equal(init.headers.Authorization,'Bearer github-test-token');
  return Response.json({id:6209829,login:'iLoreto'});
 });
 assert.equal(result.status,302);assert.equal(new URL(result.headers.get('Location')).origin,'https://chatgpt.com');
 assert.equal(calls,2);assert.equal(fixture.grants(),1);
});
test('GitHub HTTP 200 OAuth error is distinguished and never grants access',async()=>{
 for(const error of ['incorrect_client_credentials','redirect_uri_mismatch','bad_verification_code','unverified_user_email','secret-should-not-leak']){
  const fixture=callbackFixture();let calls=0;
  const result=await authHandler(fixture.request(),fixture.env,async()=>{calls++;return Response.json({error,error_description:'sensitive payload'});});
  assert.equal(result.status,400);const body=await result.text();assert.match(body,/github_token_exchange/);
  assert.ok(body.includes(error==='secret-should-not-leak'?'unknown_oauth_error':error));
  assert.doesNotMatch(body,/secret-should-not-leak|sensitive payload|test-secret/);assert.equal(calls,1);assert.equal(fixture.grants(),0);
 }
});
test('GitHub profile HTTP failure and wrong owner do not issue grants',async()=>{
 for(const profile of [Response.json({message:'sensitive upstream data'},{status:401}),Response.json({id:1234,login:'other'})]){
  const fixture=callbackFixture();let calls=0;
  const r=await authHandler(fixture.request(),fixture.env,async()=>++calls===1?Response.json({access_token:'test-token'}):profile,()=> 'https://chatgpt.com/connector_platform_oauth_redirect?error=access_denied');
  assert.equal(fixture.grants(),0);assert.equal(calls,2);
  if(profile.status===401){assert.equal(r.status,400);const body=await r.text();assert.match(body,/github_profile: http_401/);assert.doesNotMatch(body,/sensitive upstream data/);}
  else{assert.equal(r.status,302);assert.equal(new URL(r.headers.get('Location')).searchParams.get('error'),'access_denied');}
 }
});
test('token exchange network failure and malformed JSON fail closed',async()=>{
 for(const [fetcher,reason] of [[async()=>{throw Error('secret network detail');},'network_error'],[async()=>new Response('private text'),'invalid_json']]){
  await assert.rejects(upstreamIdentity('code','verifier',e,fetcher),err=>err.stage==='github_token_exchange'&&err.reason===reason&&!err.message.includes('secret'));
 }
});

test('GitHub credential-bearing requests never follow upstream redirects',async()=>{
 for(const status of [301,302,303,307,308]){
  for(const at of ['token','profile']){
   let calls=0;
   const fetcher=async(url,init)=>{
    calls++;
    assert.equal(init.redirect,'manual');
    if(at==='profile'&&calls===1)return Response.json({access_token:'dummy-token'});
    return new Response(null,{status,headers:{Location:'https://untrusted.example/collect'}});
   };
   await assert.rejects(upstreamIdentity('dummy-code','dummy-verifier',e,fetcher),err=>err.stage===(at==='token'?'github_token_exchange':'github_profile')&&err.reason==='unexpected_redirect');
   assert.equal(calls,at==='token'?1:2);
  }
 }
});
test('safe fetch exception diagnostics distinguish runtime errors and timeouts',async()=>{
 for(const [error,reason] of [[new TypeError('private detail'),'fetch_type_error'],[new DOMException('private detail','TimeoutError'),'request_timeout']]){
  await assert.rejects(upstreamIdentity('dummy-code','dummy-verifier',e,async()=>{throw error;}),err=>err.reason===reason&&!err.message.includes('private detail'));
 }
});


const allowLimit={limit:async()=>({success:true})};
const freeEnv={...e,SPORTS_FREE_ACCESS:'enabled',SPORTS_FREE_USER_LIMIT:allowLimit,SPORTS_FREE_SERVICE_LIMIT:allowLimit};
const freeAuth={...validAuth,userId:'12345'};
const freeCtx={props:{freeUserId:'12345'},auth:freeAuth};
const rpc=(method,params={})=>new Request(RESOURCE,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer test-only', 'X-Owner-Id':'6209829'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
test('enabled GitHub OAuth issues distinct non-owner grants bound to verified IDs without owner privileges',async()=>{
 const grants=[];
 const oauth={
  finishUpstream:async()=>({request:client,data:{verifier:'a'.repeat(64)},headers:new Headers()}),
  completeAuthorization:async opts=>{grants.push(opts);return {redirectTo:'https://chatgpt.com/connector_platform_oauth_redirect?code=fixture'};}
 };
 for(const profile of [{id:12345,login:'regular-user'},{id:54321,login:'another-account'}]){
  let calls=0;
  const r=await authHandler(new Request(ORIGIN+'/callback?code=test&state=bound'),{...freeEnv,OAUTH_PROVIDER:oauth},
    async()=>++calls===1?Response.json({access_token:'secret-token-fixture'}):Response.json(profile));
  assert.equal(r.status,302);assert.equal(calls,2);
  const grant=grants.at(-1);
  assert.equal(grant.userId,String(profile.id));
  assert.deepEqual(grant.props,{freeUserId:String(profile.id)});
  assert.deepEqual(grant.scope,['sports:read']);
  assert.deepEqual(grant.metadata,{});
  assert.doesNotMatch(JSON.stringify(grant),/secret-token-fixture|regular-user|another-account/);
 }
 assert.equal(grants.length,2);
 // Default-off, missing limit bindings, invalid GitHub ID and conflicting
 // owner identity all fail closed even with otherwise successful GitHub OAuth.
 for(const [env,profile] of [
  [e,{id:12345,login:'regular-user'}],
  [{...freeEnv,SPORTS_FREE_USER_LIMIT:undefined},{id:12345,login:'regular-user'}],
  [{...freeEnv,SPORTS_FREE_SERVICE_LIMIT:undefined},{id:12345,login:'regular-user'}],
  [freeEnv,{id:6209829,login:'unexpected-owner-login'}],
  [freeEnv,{id:-1,login:'invalid'}],
  [freeEnv,{id:12345,login:''}],
  [freeEnv,{id:'12345',login:'string-id'}]
 ]){
  let calls=0;
  const r=await authHandler(new Request(ORIGIN+'/callback?code=test&state=bound'),{...env,OAUTH_PROVIDER:oauth},
   async()=>++calls===1?Response.json({access_token:'test-only'}):Response.json(profile),()=> 'https://chatgpt.com/connector_platform_oauth_redirect?error=access_denied');
  assert.ok(r.status===302||r.status===400);
  if(r.status===302)assert.equal(new URL(r.headers.get('Location')).searchParams.get('error'),'access_denied');
  assert.equal(grants.length,2);
 }
});
test('free consent accurately describes GitHub-only basic access rather than owner-only',async()=>{
 const oauth={parseAuthRequest:async()=>client,describeConsent:async()=>({clientName:'ChatGPT',redirectHost:'chatgpt.com'}),beginConsent:async()=>({handle:'test',headers:new Headers()})};
 const enabled=await authHandler(new Request(ORIGIN+'/authorize'),{...freeEnv,OAUTH_PROVIDER:oauth});
 const disabled=await authHandler(new Request(ORIGIN+'/authorize'),{...e,OAUTH_PROVIDER:oauth});
 assert.match(await enabled.text(),/your own GitHub account for free basic sports research/);
 assert.match(await disabled.text(),/Only the repository owner may sign in while free access is disabled/);
});
test('free users can initialize, discover and call ESPN, but cannot invoke owner-only providers or private schema',async t=>{
 const prohibited=()=>{throw Error('free grants must not touch private services or storage')};
 const env={...freeEnv,DB:{prepare:prohibited},UFCSTATS_BROWSER:{quickAction:prohibited},UFCSTATS_SNAPSHOT_ACCESS:'enabled',MONEYPUCK_MCP:{callTool:prohibited}};
 const upstream=t.mock.method(globalThis,'fetch',async url=>{
  assert.equal(new URL(String(url)).hostname,'site.api.espn.com');
  return Response.json({events:[]});
 });
 const init=await apiHandler(rpc('initialize',{protocolVersion:'2025-11-25'}),env,freeCtx);
 assert.equal(init.status,200);assert.match((await init.json()).result.instructions,/Free read-only ESPN/);
 const listed=await apiHandler(rpc('tools/list'),env,freeCtx);
 const tools=(await listed.json()).result.tools;
 assert.deepEqual(tools.map(t=>t.name).sort(),['get_game_stats','get_health','get_injuries','get_schedule','get_scoreboard','get_standings','get_team_stats','get_ufc_fighter_history','get_ufc_fighter_profile'].sort());
 assert.ok(tools.every(t=>t.annotations.readOnlyHint&&t._meta.securitySchemes[0].scopes[0]==='sports:read'));
 const health=await apiHandler(rpc('tools/call',{name:'get_health',arguments:{}}),env,freeCtx);
 const data=JSON.parse((await health.json()).result.content[0].text);
 assert.equal(data.access,'free');assert.equal(data.ufcstats,undefined);
 for(const name of ['scan_markets','get_ufcstats_snapshot','get_ufcstats_fighter','moneypuck_get_dataset_status','unknown_tool']){
  const denied=await apiHandler(rpc('tools/call',{name,arguments:{}}),env,freeCtx);
  assert.ok((await denied.json()).error);
 }
 assert.equal(upstream.mock.callCount(),0);
 const score=await apiHandler(rpc('tools/call',{name:'get_scoreboard',arguments:{league:'nba',date:'20261225'}}),env,freeCtx);
 assert.equal(score.status,200);assert.equal((await score.json()).result.isError,false);
 assert.equal(upstream.mock.callCount(),1);
});
test('free grants cannot impersonate owners, change identity/scope/client/audience or survive disabled access',async()=>{
 const reject=[
  {},{...freeCtx,props:{freeUserId:'12345',ownerId:6209829}},
  {...freeCtx,props:{ownerId:6209829}},
  {...freeCtx,props:{freeUserId:'54321'}},
  {...freeCtx,auth:{...freeAuth,userId:'6209829'}},
  {...freeCtx,auth:{...freeAuth,userId:'012345'}},
  {...freeCtx,auth:{...freeAuth,scope:['sports:read','devops:write']}},
  {...freeCtx,auth:{...freeAuth,scope:[]}},
  {...freeCtx,auth:{...freeAuth,clientId:'https://evil.example/client.json'}},
  {...freeCtx,auth:{...freeAuth,audience:ORIGIN+'/mcp/owner'}}
 ];
 for(const ctx of reject)assert.equal((await apiHandler(rpc('tools/list'),freeEnv,ctx)).status,403);
 for(const env of [e,{...freeEnv,SPORTS_FREE_ACCESS:'disabled'},{...freeEnv,SPORTS_FREE_USER_LIMIT:undefined},{...freeEnv,SPORTS_FREE_SERVICE_LIMIT:undefined}])
  assert.equal((await apiHandler(rpc('tools/list'),env,freeCtx)).status,403);
 const {handleMcp}=await import('./mcp.ts');
 assert.equal((await handleMcp(rpc('tools/list'),fetch,freeEnv)).status,401);
});
test('free per-user and service quotas fail closed without touching ESPN; owner access is unaffected',async t=>{
 const upstream=t.mock.method(globalThis,'fetch',async()=>{throw Error('quota should block before fetch')});
 let users=0,service=0;
 const call=()=>rpc('tools/call',{name:'get_scoreboard',arguments:{league:'nba',date:'20261225'}});
 const rateLimited={...freeEnv,SPORTS_FREE_USER_LIMIT:{limit:async({key})=>{users++;assert.equal(key,'github:12345');return {success:false};}},
  SPORTS_FREE_SERVICE_LIMIT:{limit:async()=>{service++;return {success:true};}}};
 const deny=await apiHandler(call(),rateLimited,freeCtx);
 assert.equal(deny.status,429);assert.equal(deny.headers.get('Retry-After'),'60');assert.equal(users,1);assert.equal(service,0);
 const serviceLimited={...freeEnv,SPORTS_FREE_SERVICE_LIMIT:{limit:async({key})=>{assert.equal(key,'sports-free');return {success:false};}}};
 assert.equal((await apiHandler(call(),serviceLimited,freeCtx)).status,429);
 const failure={...freeEnv,SPORTS_FREE_USER_LIMIT:{limit:async()=>{throw Error('private limiter detail');}}};
 const unavailable=await apiHandler(call(),failure,freeCtx);
 assert.equal(unavailable.status,503);assert.doesNotMatch(await unavailable.text(),/private limiter detail/);
 assert.equal(upstream.mock.callCount(),0);
 const ownerResult=await apiHandler(rpc('tools/list'),rateLimited,{props:{ownerId:6209829},auth:validAuth});
 assert.equal(ownerResult.status,200);assert.equal((await ownerResult.json()).result.tools.length,22);
 assert.equal(users,1);assert.equal(service,0);
});
