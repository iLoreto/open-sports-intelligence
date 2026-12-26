import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ORIGIN,RESOURCE,allowedClient,githubAuthorizeUrl,authHandler,apiHandler,createGateway,upstreamIdentity} from './sports-oauth-flow.mjs';
const worker=createGateway({fetch(){throw Error('Disabled gateway must never contact OAuth runtime')}});
const client={clientId:'https://chatgpt.com/oauth/client.json',redirectUri:'https://chatgpt.com/connector_platform_oauth_redirect',scope:['sports:read']};
const validAuth={scope:['sports:read'],userId:'6209829',clientId:client.clientId,audience:RESOURCE};
const allow={limit:async()=>({success:true})};
const e={SPORTS_CLIENT_RATE_LIMIT:allow,SPORTS_SERVICE_RATE_LIMIT:allow,SPORTS_PROVIDER_RATE_LIMIT:allow,SPORTS_HEAVY_RATE_LIMIT:allow,MONEYPUCK_GATEWAY_ACCESS:'enabled',SPORTS_GITHUB_CLIENT_ID:'test-id',SPORTS_GITHUB_CLIENT_SECRET:'test-secret',MONEYPUCK_MCP:{callTool:async()=>JSON.stringify({content:[{type:'text',text:'{"stale":true}'}],isError:false})},OAUTH_KV:{}};
test('exact ChatGPT client and redirect remain required',()=>{
 assert.equal(allowedClient(client),true);
 assert.equal(allowedClient({...client,redirectUri:'https://evil.example/'}),false);
 assert.equal(allowedClient({...client,clientId:'https://evil.example/client.json'}),false);
});
test('deployment preserves operator-managed gateway flag instead of declaring a conflicting default',()=>{
 const config=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
 assert.equal(config.keep_vars,true);
 assert.equal(Object.hasOwn(config.vars??{},'MONEYPUCK_GATEWAY_ACCESS'),false);
 assert.equal(Object.hasOwn(config.vars??{},'SPORTS_FREE_ACCESS'),false);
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
 assert.equal(r.status,200);const consent=await r.text();assert.match(consent,/&#60;script&#62;/);assert.match(consent,/same Sports Radar tools as every authenticated user/);assert.doesNotMatch(consent,/Only the repository owner/);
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
 assert.equal(listed.length,23);
 assert.ok(listed.some(tool=>tool.name==='scan_markets'));
 assert.equal(new Set(listed.map(tool=>tool.name)).size,23);
 assert.deepEqual(listed.filter(tool=>!tool.annotations.readOnlyHint).map(tool=>tool.name),['get_ufcstats_fighter']);
 for(const tool of listed){
  assert.deepEqual(tool._meta.securitySchemes,[{type:'oauth2',scopes:['sports:read']}]);
  assert.equal(tool.annotations.readOnlyHint,tool.name!=='get_ufcstats_fighter');
  assert.equal(tool.annotations.destructiveHint,false);
 }
 // Missing private binding may limit the internal listing, but never expose a no-auth scheme.
 const {handleMcp}=await import('./mcp.ts');
 const subset=await handleMcp(req(),fetch,{},true,'6209829');
 const seven=(await subset.json()).result.tools;assert.equal(seven.length,13);
 assert.ok(seven.some(tool=>tool.name==='analyze_matchup'));
 assert.ok(seven.every(tool=>!tool.name.startsWith('moneypuck_')));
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
 const oauth={finishUpstream:async()=>({request:client,data:{verifier:'a'.repeat(64)},headers:new Headers()}),completeAuthorization:async(opts)=>{grants++;assert.equal(opts.userId,'6209829');assert.deepEqual(opts.props,{githubUserId:'6209829'});assert.deepEqual(opts.scope,['sports:read']);return {redirectTo:'https://chatgpt.com/connector_platform_oauth_redirect?code=downstream-test'};}};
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
test('GitHub profile HTTP failure or malformed identity never issues grants',async()=>{
 for(const profile of [Response.json({message:'sensitive upstream data'},{status:401}),Response.json({id:-1,login:'other'}),Response.json({id:0,login:'other'}),Response.json({id:'1234',login:'other'}),Response.json({id:1234,login:' '}),Response.json({id:1234})]){
  const fixture=callbackFixture();let calls=0;
  const r=await authHandler(fixture.request(),fixture.env,async()=>++calls===1?Response.json({access_token:'test-token'}):profile);
  assert.equal(fixture.grants(),0);assert.equal(calls,2);assert.equal(r.status,400);
  const body=await r.text();assert.match(body,/github_profile: (http_401|invalid_identity)/);assert.doesNotMatch(body,/sensitive upstream data/);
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

const rpc=(method,params={})=>new Request(RESOURCE,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer test-only','X-Owner-Id':'6209829'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
test('all valid GitHub identities get equal full Sports Radar grants without flags or owner checks',async t=>{
 const grants=[];
 const oauth={
  finishUpstream:async()=>({request:client,data:{verifier:'a'.repeat(64)},headers:new Headers()}),
  completeAuthorization:async opts=>{grants.push(opts);return {redirectTo:'https://chatgpt.com/connector_platform_oauth_redirect?code=fixture'};}
 };
 let moneyPuckCalls=0;const env={...e,OAUTH_PROVIDER:oauth,MONEYPUCK_MCP:{callTool:async(name,args)=>{moneyPuckCalls++;assert.equal(name,'get_dataset_status');assert.deepEqual(args,{});return JSON.stringify({content:[{type:'text',text:'{"stale":true}'}],isError:false});}}};
 const ownerList=(await (await apiHandler(rpc('tools/list'),env,{props:{ownerId:6209829},auth:validAuth})).json()).result.tools;
 assert.equal(ownerList.length,23);
 assert.ok(['scan_markets','get_ufcstats_fighter','get_ufcstats_snapshot','moneypuck_get_dataset_status','get_scoreboard'].every(name=>ownerList.some(tool=>tool.name===name)));
 const upstream=t.mock.method(globalThis,'fetch',async url=>{assert.equal(new URL(String(url)).hostname,'site.api.espn.com');return Response.json({events:[]});});
 for(const profile of [{id:12345,login:'regular-user'},{id:54321,login:'another-account'},{id:6209829,login:'renamed-owner'}]){
  let calls=0;
  const r=await authHandler(new Request(ORIGIN+'/callback?code=test&state=bound'),env,
   async()=>++calls===1?Response.json({access_token:'secret-token-fixture'}):Response.json(profile));
  assert.equal(r.status,302);assert.equal(calls,2);
  const grant=grants.at(-1),userId=String(profile.id);
  assert.equal(grant.userId,userId);assert.deepEqual(grant.props,{githubUserId:userId});
  assert.deepEqual(grant.scope,['sports:read']);assert.deepEqual(grant.metadata,{});
  assert.doesNotMatch(JSON.stringify(grant),/secret-token-fixture|regular-user|another-account|renamed-owner/);
  const ctx={props:grant.props,auth:{...validAuth,userId,scope:grant.scope}};
  const init=await apiHandler(rpc('initialize',{protocolVersion:'2025-11-25'}),env,ctx);
  assert.equal(init.status,200);
  const list=await apiHandler(rpc('tools/list'),env,ctx);
  assert.equal(list.status,200);assert.deepEqual((await list.json()).result.tools,ownerList);
  const score=await apiHandler(rpc('tools/call',{name:'get_scoreboard',arguments:{league:'nba',date:'20261225'}}),env,ctx);
  assert.equal(score.status,200);assert.equal((await score.json()).result.isError,false);
  const puck=await apiHandler(rpc('tools/call',{name:'moneypuck_get_dataset_status',arguments:{}}),env,ctx);
  assert.equal(puck.status,200);assert.equal((await puck.json()).result.isError,false);
  const unknown=await apiHandler(rpc('tools/call',{name:'devops_update_repository',arguments:{}}),env,ctx);
  assert.ok((await unknown.json()).error);
 }
 assert.equal(grants.length,3);assert.equal(moneyPuckCalls,3);assert.equal(upstream.mock.callCount(),3);
});
test('non-owner grants fail closed for mismatched identity, wrong scope/client/audience or missing configuration',async()=>{
 const auth={...validAuth,userId:'12345'},ctx={props:{githubUserId:'12345'},auth};
 for(const bad of [
  {},{...ctx,props:{}},{...ctx,props:{githubUserId:'54321'}},
  {...ctx,props:{ownerId:6209829}},{...ctx,props:{githubUserId:'12345',ownerId:6209829}},
  {...ctx,auth:{...auth,userId:'6209829'}},{...ctx,auth:{...auth,userId:'012345'}},
  {props:{githubUserId:'0'},auth:{...auth,userId:'0'}},
  {props:{githubUserId:'9007199254740992'},auth:{...auth,userId:'9007199254740992'}},
  {props:{githubUserId:12345},auth:{...auth,userId:12345}},
  {...ctx,auth:{...auth,scope:['sports:read','devops:write']}},
  {...ctx,auth:{...auth,scope:[]}},
  {...ctx,auth:{...auth,clientId:'https://evil.example/client.json'}},
  {...ctx,auth:{...auth,audience:ORIGIN+'/mcp/owner'}}
 ])assert.equal((await apiHandler(rpc('tools/list'),e,bad)).status,403);
 assert.equal((await apiHandler(rpc('tools/list'),{...e,MONEYPUCK_GATEWAY_ACCESS:'disabled'},ctx)).status,503);
 const {handleMcp}=await import('./mcp.ts');
 assert.equal((await handleMcp(rpc('tools/list'),fetch,e)).status,401);
});

test('identical GitHub-account admission budget for legacy owner and ordinary beta accounts; token/IP/spoofed headers do not change identity',async t=>{
 const keys=[],providerKeys=[];
 const clientLimiter={limit:async({key})=>{keys.push(key);return {success:true};}};
 const env={...e,SPORTS_CLIENT_RATE_LIMIT:clientLimiter,SPORTS_PROVIDER_RATE_LIMIT:{limit:async({key})=>{providerKeys.push(key);return {success:false};}}};
 const noFetch=t.mock.method(globalThis,'fetch',async()=>{throw Error('throttled request reached provider');});
 const user=id=>({props:{githubUserId:id},auth:{...validAuth,userId:id}});
 const owner={props:{ownerId:6209829},auth:validAuth};
 const req=(auth='token-one',network='192.0.2.10',name='get_scoreboard')=>new Request(RESOURCE,{method:'POST',
   headers:{'Content-Type':'application/json',Authorization:'Bearer '+auth,'CF-Connecting-IP':network,'X-GitHub-Id':'9999'},
   body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{league:'nba',date:'20261225'}}})});
 for(const [ctx,token,ip] of [[owner,'token-one','192.0.2.10'],[user('6209829'),'token-two','192.0.2.11'],[user('12345'),'token-three','192.0.2.10'],[user('12345'),'token-four','192.0.2.11']]){
  const r=await apiHandler(req(token,ip),env,ctx);
  assert.equal(r.status,200);assert.equal(r.headers.get('Retry-After'),'60');
  const body=(await r.json()).result;assert.equal(body.isError,true);
  assert.equal(JSON.parse(body.content[0].text).code,'RATE_LIMITED');assert.equal(JSON.parse(body.content[0].text).retryAfterSeconds,60);
 }
 assert.equal(keys.length,4);assert.match(keys[0],/^[a-f0-9]{64}$/);
 assert.equal(keys[0],keys[1]);assert.equal(keys[2],keys[3]);assert.notEqual(keys[0],keys[2]);
 assert.deepEqual(providerKeys,['espn','espn','espn','espn']);
 const denied=await apiHandler(req(),env,{props:{githubUserId:'12345'},auth:validAuth});
 assert.equal(denied.status,403);assert.equal(keys.length,4);assert.equal(noFetch.mock.callCount(),0);
});

test('limiter failure/exhaustion is a recoverable tool error, not an auth error; discovery and health remain available',async t=>{
 const blocked={limit:async()=>({success:false})};
 const noFetch=t.mock.method(globalThis,'fetch',async()=>{throw Error('denied request reached provider');});
 const ctx={props:{githubUserId:'12345'},auth:{...validAuth,userId:'12345'}};
 const rpc=(method,params={})=>new Request(RESOURCE,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
 const score={name:'get_scoreboard',arguments:{league:'nba',date:'20261225'}};
 for(const [binding,limiter,code] of [
  ['SPORTS_CLIENT_RATE_LIMIT',blocked,'RATE_LIMITED'],['SPORTS_SERVICE_RATE_LIMIT',blocked,'RATE_LIMITED'],
  ['SPORTS_PROVIDER_RATE_LIMIT',undefined,'RATE_LIMIT_UNAVAILABLE'],['SPORTS_CLIENT_RATE_LIMIT',{limit:async()=>{throw Error('secret limiter exception');}},'RATE_LIMIT_UNAVAILABLE'],
  ['SPORTS_SERVICE_RATE_LIMIT',{limit:async()=>({success:'yes'})},'RATE_LIMIT_UNAVAILABLE']
 ]){
  const env={...e,[binding]:limiter};
  const r=await apiHandler(rpc('tools/call',score),env,ctx);
  assert.equal(r.status,200);assert.equal(r.headers.get('Retry-After'),'60');
  const res=(await r.json()).result;assert.equal(res.isError,true);assert.equal(JSON.parse(res.content[0].text).code,code);
  assert.equal((await apiHandler(rpc('initialize',{protocolVersion:'2025-11-25'}),env,ctx)).status,200);
  assert.equal((await apiHandler(rpc('ping'),env,ctx)).status,200);
  assert.equal((await (await apiHandler(rpc('tools/list'),env,ctx)).json()).result.tools.length,23);
  assert.equal((await (await apiHandler(rpc('tools/call',{name:'get_health',arguments:{}}),env,ctx)).json()).result.isError,false);
 }
 const heavy=await apiHandler(rpc('tools/call',{name:'scan_markets',arguments:{provider:'novig',league:'nba',min:1,max:99}}),
  {...e,SPORTS_HEAVY_RATE_LIMIT:blocked},ctx);
 assert.equal(JSON.parse((await heavy.json()).result.content[0].text).code,'RATE_LIMITED');
 assert.equal(noFetch.mock.callCount(),0);
 const {handleMcp}=await import('./mcp.ts');
 assert.equal((await handleMcp(rpc('tools/call',score),fetch,e,true)).status,401);
});

test('deployment declares four independent one-minute admission bindings without new secrets or tier flags',()=>{
 const cfg=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
 assert.deepEqual(Object.fromEntries(cfg.ratelimits.map(({name,simple})=>[name,simple])),
  {SPORTS_CLIENT_RATE_LIMIT:{limit:60,period:60},SPORTS_SERVICE_RATE_LIMIT:{limit:300,period:60},
   SPORTS_PROVIDER_RATE_LIMIT:{limit:120,period:60},SPORTS_HEAVY_RATE_LIMIT:{limit:30,period:60}});
 assert.equal(new Set(cfg.ratelimits.map(x=>x.namespace_id)).size,4);
});

// Synthetic service credentials: never use production secrets in fixtures.
const DIAG_CLIENT_SECRET='a'.repeat(64),DIAG_SIGNING_SECRET='b'.repeat(64);
const diagEnv={...e,DEEP_DIVE_ACCESS:'free',SPORTS_DEVOPS_DIAGNOSTICS_ACCESS:'enabled',
 SPORTS_RADAR_DEVOPS_CLIENT_SECRET:DIAG_CLIENT_SECRET,SPORTS_RADAR_DEVOPS_SIGNING_SECRET:DIAG_SIGNING_SECRET};
const diagForm={grant_type:'client_credentials',scope:'sports:diagnostics',resource:RESOURCE};
const tokenReq=({form=diagForm,secret=DIAG_CLIENT_SECRET,client='iloreto-devops',authorization,origin,path='/oauth/devops/token',method='POST',contentType='application/x-www-form-urlencoded',raw}={})=>
 new Request(ORIGIN+path,{method,headers:{Authorization:authorization??'Basic '+btoa(client+':'+secret),'Content-Type':contentType,...(origin?{Origin:origin}:{})},
  ...(method==='POST'?{body:raw??new URLSearchParams(form).toString()}: {})});
const serviceRpc=(access,method='tools/list',params={},headers={})=>new Request(RESOURCE,{method:'POST',headers:{
 'Content-Type':'application/json',Authorization:'Bearer '+access,...headers},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
const diagGateway=createGateway({fetch(){return new Response('SDK fallback',{status:401});}});
test('service OAuth token is disabled by default, independently configured, exact confidential client and fixed resource/scope',async()=>{
 for(const env of [e,{...diagEnv,SPORTS_DEVOPS_DIAGNOSTICS_ACCESS:'disabled'},{...diagEnv,SPORTS_RADAR_DEVOPS_CLIENT_SECRET:undefined},
  {...diagEnv,SPORTS_RADAR_DEVOPS_SIGNING_SECRET:'weak'},{...diagEnv,SPORTS_RADAR_DEVOPS_SIGNING_SECRET:DIAG_CLIENT_SECRET}]){
  assert.equal((await diagGateway.fetch(tokenReq(),env,{})).status,503);
 }
 for(const args of [{secret:'c'.repeat(64)},{client:'someone-else'},{authorization:'Bearer '+DIAG_CLIENT_SECRET},{authorization:'Basic !!'}]){
  const r=await diagGateway.fetch(tokenReq(args),diagEnv,{});
  assert.equal(r.status,401);assert.equal((await r.json()).error,'invalid_client');assert.match(r.headers.get('WWW-Authenticate'),/^Basic/);
 }
 for(const args of [{form:{...diagForm,scope:'sports:read'}},{form:{...diagForm,scope:'sports:diagnostics sports:read'}},
  {form:{...diagForm,resource:ORIGIN+'/api/health'}},{form:{...diagForm,grant_type:'refresh_token'}},
  {form:{...diagForm,client_secret:DIAG_CLIENT_SECRET}},{raw:new URLSearchParams(diagForm)+'&scope=sports:read'},{raw:'x'.repeat(2049)}])
  assert.equal((await diagGateway.fetch(tokenReq(args),diagEnv,{})).status,400);
 assert.equal((await diagGateway.fetch(tokenReq({origin:'https://evil.example'}),diagEnv,{})).status,403);
 assert.equal((await diagGateway.fetch(tokenReq({method:'GET'}),diagEnv,{})).status,405);
 assert.equal((await diagGateway.fetch(tokenReq({contentType:'application/json'}),diagEnv,{})).status,415);
 assert.equal((await diagGateway.fetch(tokenReq({path:'/oauth/devops/token?secret=x'}),diagEnv,{})).status,404);
 const r=await diagGateway.fetch(tokenReq(),diagEnv,{});assert.equal(r.status,200);
 assert.equal(r.headers.get('Cache-Control'),'no-store');assert.equal(r.headers.get('Pragma'),'no-cache');
 const grant=await r.json();assert.equal(grant.token_type,'Bearer');assert.equal(grant.scope,'sports:diagnostics');assert.equal(grant.expires_in,300);
 assert.match(grant.access_token,/^srd1\.\d{10}\.\d{10}\.[a-f0-9]{32}\.[a-f0-9]{64}$/);assert.equal(Object.hasOwn(grant,'refresh_token'),false);
 assert.doesNotMatch(JSON.stringify(grant),new RegExp(DIAG_CLIENT_SECRET+'|'+DIAG_SIGNING_SECRET));
 const next=await (await diagGateway.fetch(tokenReq(),diagEnv,{})).json();assert.notEqual(next.access_token,grant.access_token);
});
test('service OAuth token expiry, tampering, rotation, audience and admission fail closed',async()=>{
 const {issueDevopsToken,verifyDevopsToken}=await import('./sports-devops-auth.mjs');
 const now=1800000000;
 const token=(await (await issueDevopsToken(tokenReq(),diagEnv,now)).json()).access_token;
 assert.equal(await verifyDevopsToken(serviceRpc(token),diagEnv,now),true);
 assert.equal(await verifyDevopsToken(serviceRpc(token),diagEnv,now+299),true);
 assert.equal(await verifyDevopsToken(serviceRpc(token),diagEnv,now+300),false);
 assert.equal(await verifyDevopsToken(serviceRpc(token),diagEnv,now-1),false);
 assert.equal(await verifyDevopsToken(serviceRpc(token.slice(0,-1)+(token.endsWith('0')?'1':'0')),diagEnv,now),false);
 for(const changed of [{SPORTS_RADAR_DEVOPS_CLIENT_SECRET:'c'.repeat(64)},{SPORTS_RADAR_DEVOPS_SIGNING_SECRET:'d'.repeat(64)},{SPORTS_DEVOPS_DIAGNOSTICS_ACCESS:'disabled'}])
  assert.equal(await verifyDevopsToken(serviceRpc(token),{...diagEnv,...changed},now),false);
 assert.equal(await verifyDevopsToken(new Request(ORIGIN+'/api/health',{headers:{Authorization:'Bearer '+token}}),diagEnv,now),false);
 for(const [limiter,status] of [[undefined,503],[{limit:async()=>({success:false})},429],[{limit:async()=>{throw Error('secret');}},503]]){
  const r=await issueDevopsToken(tokenReq(),{...diagEnv,SPORTS_CLIENT_RATE_LIMIT:limiter},now);
  assert.equal(r.status,status);assert.equal(r.headers.get('Retry-After'),'60');assert.doesNotMatch(await r.text(),/secret/);
 }
 const keys=[];
 const r=await issueDevopsToken(tokenReq(),{...diagEnv,SPORTS_CLIENT_RATE_LIMIT:{limit:async({key})=>{keys.push(key);return {success:keys.length===1};}}},now);
 assert.equal(r.status,429);assert.equal(keys.length,2);assert.match(keys[0],/^devops-token-ip:[a-f0-9]{64}$/);assert.equal(keys[1],'devops-token-client:iloreto-devops');
});
test('service grants cannot impersonate a GitHub user, initialize storage, discover or call non-diagnostic tools; use shared rate limits',async t=>{
 const keys=[];let providerCalls=0,dbCalls=0,moneyCalls=0;
 const env={...diagEnv,DB:{prepare(){dbCalls++;throw Error('diagnostic storage write');}},
  MONEYPUCK_MCP:{callTool(){moneyCalls++;throw Error('unauthorized provider');}},
  SPORTS_CLIENT_RATE_LIMIT:{limit:async({key})=>{keys.push(key);return {success:true};}}};
 const upstream=t.mock.method(globalThis,'fetch',async(url,init)=>{providerCalls++;assert.equal(new URL(String(url)).hostname,'site.api.espn.com');assert.equal(new Headers(init?.headers).get('Authorization'),null);return Response.json({events:[]});});
 const grant=await (await diagGateway.fetch(tokenReq(),env,{})).json();
 const access=grant.access_token;
 const list=await diagGateway.fetch(serviceRpc(access),env,{});
 assert.equal(list.status,200);
 const tools=(await list.json()).result.tools;
 assert.deepEqual(tools.map(x=>x.name).sort(),['analyze_matchup','deep_dive_matchup','deep_dive_teams','get_scoreboard']);
 assert.ok(tools.every(x=>x.annotations.readOnlyHint===true&&x._meta.securitySchemes[0].scopes[0]==='sports:diagnostics'));
 assert.equal((await diagGateway.fetch(serviceRpc(access,'initialize',{protocolVersion:'2025-11-25'}),env,{})).status,200);
 assert.equal(dbCalls,0);
 for(const name of ['scan_markets','get_health','get_ufcstats_fighter','get_ufcstats_snapshot','moneypuck_get_dataset_status','get_game_stats']){
  const r=await diagGateway.fetch(serviceRpc(access,'tools/call',{name,arguments:{}}),env,{});
  assert.equal((await r.json()).error.code,-32601);
 }
 assert.equal(providerCalls,0);assert.equal(moneyCalls,0);
 const score={name:'get_scoreboard',arguments:{league:'nba',date:'20261225'}};
 const result=await diagGateway.fetch(serviceRpc(access,'tools/call',score,{'X-Owner-Id':'6209829'}),env,{});
 assert.equal((await result.json()).result.isError,false);
 assert.equal(providerCalls,1);
 assert.equal(keys.length,3);assert.match(keys.at(-1),/^[a-f0-9]{64}$/);
 const blocked=await diagGateway.fetch(serviceRpc(access,'tools/call',score),{...env,SPORTS_PROVIDER_RATE_LIMIT:{limit:async()=>({success:false})}},{});
 assert.equal(JSON.parse((await blocked.json()).result.content[0].text).code,'RATE_LIMITED');
 assert.equal(providerCalls,1);
 const gated=await diagGateway.fetch(serviceRpc(access,'tools/list'),{...env,DEEP_DIVE_ACCESS:'disabled'},{});
 assert.deepEqual((await gated.json()).result.tools.map(x=>x.name).sort(),['analyze_matchup','get_scoreboard']);
 const denyDeep=await diagGateway.fetch(serviceRpc(access,'tools/call',{name:'deep_dive_matchup',arguments:{league:'nba',eventId:'123'}}),{...env,DEEP_DIVE_ACCESS:'disabled'},{});
 assert.ok((await denyDeep.json()).error);
 const forged=await diagGateway.fetch(serviceRpc(access.slice(0,-1)+(access.endsWith('0')?'1':'0')),env,{});
 assert.equal(forged.status,401);assert.match(forged.headers.get('WWW-Authenticate'),/^Bearer/);
 const disabled=await diagGateway.fetch(serviceRpc(access),{...env,SPORTS_DEVOPS_DIAGNOSTICS_ACCESS:'disabled'},{});
 assert.equal(disabled.status,401);
 // A service token cannot use the SDK user handler, nor does it affect any
 // existing valid human grant's full catalog.
 assert.equal((await apiHandler(serviceRpc(access),env,{auth:{...validAuth,clientId:'iloreto-devops',scope:['sports:diagnostics']}})).status,403);
 const human=await apiHandler(rpc('tools/list'),env,{auth:validAuth,props:{ownerId:6209829}});
 assert.ok((await human.json()).result.tools.some(t=>t.name==='scan_markets'));
 assert.equal(dbCalls,0);assert.equal(moneyCalls,0);assert.equal(upstream.mock.callCount(),1);
});

test('DevOps obtains a real scoped token then runs scoreboard and all three shared API/MCP parity cases against a frozen ESPN fixture',async t=>{
 const {verifyParity,smokeRadar}=await import('../../devops-mcp/radar-parity.mjs');
 const {default:web}=await import('./index.ts');
 const competitors=[{team:{id:'27',displayName:'Washington'},homeAway:'home',score:'103'},{team:{id:'22',displayName:'Portland'},homeAway:'away',score:'101'}];
 const events=Array.from({length:20},(_,i)=>({id:String(1000+i),date:new Date(Date.UTC(2025,0,25-i)).toISOString(),status:{type:{completed:true}},competitions:[{competitors}]}));
 const env={...diagEnv,ASSETS:{fetch(){throw Error('unexpected asset');}}};
 const requests=[];
 t.mock.method(globalThis,'fetch',async(input,init)=>{
  const url=new URL(String(input));assert.equal(new Headers(init?.headers).get('Authorization'),null);
  assert.ok(url.hostname==='site.api.espn.com');assert.ok(url.pathname.includes('/basketball/nba/'));
  if(url.pathname.endsWith('/scoreboard'))return Response.json({events:[{id:'123'}]});
  if(url.pathname.endsWith('/summary'))return Response.json({header:{season:{year:2026},competitions:[{date:'2026-12-31T00:00:00Z',competitors}]},injuries:[]});
  if(url.pathname.endsWith('/schedule'))return Response.json({events});
  if(/\/teams\/(27|wsh)$/.test(url.pathname))return Response.json({team:competitors[0].team});
  if(/\/teams\/(22|por)$/.test(url.pathname))return Response.json({team:competitors[1].team});
  if(url.pathname.endsWith('/standings'))return Response.json({});
  if(url.pathname.endsWith('/injuries'))return Response.json({injuries:[]});
  throw Error('Unexpected fixture endpoint');
 });
 const transport=async(url,init)=>{
  const request=new Request(url,init),path=new URL(url).pathname;
  requests.push({path,authorization:request.headers.get('Authorization')});
  // The real OAuth SDK is exercised in the separate workerd test. This
  // fixture uses the same gateway wrapper's signed service authorization.
  if(path==='/mcp'||path==='/oauth/devops/token')return diagGateway.fetch(request,env,{});
  return web.fetch(request,env);
 };
 const clientEnv={SPORTS_RADAR_DEVOPS_CLIENT_SECRET:DIAG_CLIENT_SECRET};
 const smoke=await smokeRadar({league:'nba',date:'20261226'},clientEnv,transport);
 assert.equal(smoke.status,'PASS');assert.equal(smoke.mcp.events,1);
 for(const args of [
  {kind:'analyze_matchup',league:'nba',eventId:'123'},
  {kind:'deep_dive_matchup',league:'nba',eventId:'123'},
  {kind:'deep_dive_teams',league:'nba',leftTeamId:'27',rightTeamId:'22',portalLeftId:'30',portalRightId:'25',sample:'10'}
 ]){
  const result=await verifyParity(args,clientEnv,transport);
  assert.equal(result.status,'MATCH',JSON.stringify(result));
  assert.equal(result.matches.snapshot,true);assert.equal(result.matches.normalizedReport,true);
  assert.equal(result.api.snapshotId,result.mcp.snapshotId);
  assert.equal(result.api.reportFingerprint,result.mcp.reportFingerprint);
 }
 assert.equal(requests.filter(r=>r.path==='/oauth/devops/token').length,4);
 assert.ok(requests.filter(r=>r.path.startsWith('/api/')).every(r=>r.authorization===null));
 assert.ok(requests.filter(r=>r.path==='/mcp').every(r=>r.authorization?.startsWith('Bearer srd1.')));
 assert.equal(new Set(requests.filter(r=>r.path==='/mcp').map(r=>r.authorization)).size,4);
});
