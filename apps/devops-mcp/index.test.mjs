import test from 'node:test';
import assert from 'node:assert/strict';
import {handle} from './index.mjs';
const resource='https://devops.example.test/mcp',issuer='https://identity.example.test',head='a'.repeat(40),name='fix/merged';
const env={DEVOPS_ACCESS:'enabled',RESOURCE_URL:resource,OAUTH_ISSUER:issuer,OAUTH_INTROSPECTION_URL:issuer+'/introspect',OAUTH_INTROSPECTION_CLIENT_ID:'resource-client',OAUTH_INTROSPECTION_SECRET:'test-secret',OWNER_SUB:'owner',GITHUB_READ_TOKEN:'read-token',GITHUB_ACTIONS_TOKEN:'actions-token',GITHUB_METADATA_TOKEN:'metadata-token'};
const token={active:true,iss:issuer,sub:'owner',aud:resource,exp:Math.floor(Date.now()/1000)+3600,scope:'devops:read devops:write'};
const diagSecret='e9'.repeat(32),diagToken='srd1.1800000000.1800000300.'+'b'.repeat(32)+'.'+'c'.repeat(64);
const diagGrant={access_token:diagToken,token_type:'Bearer',scope:'sports:diagnostics',expires_in:300};
const diagBasic='Basic '+btoa('iloreto-devops:'+diagSecret);
const reply=(body,status=200)=>status===204?new Response(null,{status}):Response.json(body,{status});
function fixture({claims={},ahead=0,protectedBranch=false,prs=[],tip=head,providerError=0,description='old',approvalGate=true,creationOwner=6209829,creationStatus=201,creationMismatch=false}={}){
 const calls=[];
 const fetcher=async(url,init={})=>{
  calls.push({url:String(url),method:init.method??'GET',auth:new Headers(init.headers).get('Authorization'),body:init.body});
  const u=new URL(url);
  if(u.hostname==='identity.example.test')return reply({...token,...claims});
  if(providerError)return reply({},providerError);
  if(u.hostname==='api.github.com'&&u.pathname==='/user')return reply({id:creationOwner,login:'iLoreto'});
  if(u.hostname==='api.github.com'&&u.pathname==='/user/repos'){
   const p=JSON.parse(init.body);
   return reply({id:123,owner:{id:6209829},full_name:'iLoreto/'+p.name,private:creationMismatch?!p.private:p.private,description:p.description,default_branch:'main'},creationStatus);
  }
  if(u.pathname.endsWith('/dispatches'))return reply(null,204);
  if(init.method==='PATCH')return reply({description:JSON.parse(init.body).description});
  if(u.pathname.endsWith('/branches'))return reply([{name,protected:false,commit:{sha:head}}]);
  if(u.pathname.includes('/branches/'))return reply({name,protected:protectedBranch,commit:{sha:tip}});
  if(u.pathname.includes('/compare/'))return reply({ahead_by:ahead,behind_by:2,status:ahead?'diverged':'behind'});
  if(u.pathname.endsWith('/pulls'))return reply(prs);
  if(u.pathname.endsWith('/environments/devops-owner'))return reply({protection_rules:approvalGate?[{type:'required_reviewers',prevent_self_review:false,reviewers:[{type:'User',reviewer:{login:'iLoreto'}}]}]:[]});
  if(u.pathname.endsWith('/deployments'))return reply([]);
  if(u.pathname.endsWith('/api/health'))return reply({status:'ok',backgroundScanning:false});
  if(u.pathname==='/oauth/devops/token')return reply(diagGrant);
  if(u.pathname==='/mcp')return reply({jsonrpc:'2.0',id:1,result:{content:[{type:'text',text:JSON.stringify({source:'https://site.api.espn.com/apis/site/v2/sports/soccer/uefa.champions/scoreboard?dates=20261209&limit=100',fetchedAt:'2026-12-09T20:00:00Z',data:{events:[{id:'1'}]}})}],isError:false}});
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
 assert.equal(r.json.result.tools.length,11);assert.equal(r.json.result.tools.find(t=>t.name==='delete_branch').annotations.destructiveHint,true);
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
 const f=fixture();assert.equal((await call('run_smoke_tests',{league:'champions',date:'20261209'},f,{...env,SPORTS_RADAR_DEVOPS_CLIENT_SECRET:diagSecret})).value.mcp.events,1);
 assert.equal(f.calls.find(x=>x.url.endsWith('/mcp')&&x.url.includes('workers.dev')).auth,'Bearer '+diagToken);
 assert.equal((await call('run_smoke_tests',{league:'champions',date:'20260230'})).json.result.isError,true);
});
test('invalid args and sanitized upstream failure',async()=>{
 assert.equal((await call('list_branches',{url:'https://evil.test'})).json.error.code,-32602);
 const f=fixture({providerError:502});const r=await call('list_branches',{},f);assert.equal(r.value.error,'GitHub HTTP 502');assert.doesNotMatch(JSON.stringify(r.json),/read-token|test-secret/);
});

const creation={name:'iloreto-t1000',description:'Open-source wildlife deterrence',visibility:'public',license:'mit',confirmation:'CREATE iLoreto/iloreto-t1000 public LICENSE mit DESCRIPTION Open-source wildlife deterrence'};
const createEnabled={...enabled,DEVOPS_REPOSITORY_CREATION:'enabled',GITHUB_REPOSITORY_CREATION_TOKEN:'creation-token'};
const posts=f=>f.calls.filter(x=>x.url==='https://api.github.com/user/repos'&&x.method==='POST');
test('repository creation is discovered as a write and denied to read-only clients',async()=>{
 const f=fixture({claims:{scope:'devops:read'}});const tool=(await rpc('tools/list',{},f)).json.result.tools.find(t=>t.name==='create_repository');
 assert.equal(tool.annotations.readOnlyHint,false);assert.deepEqual(tool._meta.securitySchemes[0].scopes,['devops:read','devops:write']);
 assert.equal((await call('create_repository',creation,f,createEnabled)).status,403);assert.equal(posts(f).length,0);
});
test('repository creation requires separate opt-in, token, exact confirmation and valid inputs',async()=>{
 for(const [a,e] of [[creation,enabled],[creation,{...createEnabled,DEVOPS_WRITES:'disabled'}],[creation,{...createEnabled,GITHUB_REPOSITORY_CREATION_TOKEN:undefined}],[{...creation,confirmation:'yes'},createEnabled],[{...creation,name:'other/repo'},createEnabled],[{...creation,visibility:'internal'},createEnabled],[{...creation,license:'bad'},createEnabled],[{...creation,description:'bad\ntext'},createEnabled]]){
  const f=fixture();assert.equal((await call('create_repository',a,f,e)).json.result.isError,true);assert.equal(posts(f).length,0);
 }
});
test('repository creation verifies the dedicated token owner before any POST',async()=>{
 const f=fixture({creationOwner:7});assert.equal((await call('create_repository',creation,f,createEnabled)).value.error,'Repository creation credential owner mismatch');assert.equal(posts(f).length,0);
});
test('creates one confirmed public MIT repository using only the dedicated credential',async()=>{
 const f=fixture();const r=await call('create_repository',creation,f,createEnabled);assert.equal(r.value.created,true);assert.equal(r.value.repository,'iLoreto/iloreto-t1000');
 assert.equal(posts(f).length,1);assert.equal(posts(f)[0].auth,'Bearer creation-token');
 assert.deepEqual(JSON.parse(posts(f)[0].body),{name:creation.name,description:creation.description,private:false,auto_init:true,license_template:'mit',has_issues:true,has_wiki:false});
});
test('private repository without license is explicit and duplicates or uncertain responses never retry',async()=>{
 const a={...creation,visibility:'private',license:'none',confirmation:'CREATE iLoreto/'+creation.name+' private LICENSE none DESCRIPTION '+creation.description};
 const f=fixture();assert.equal((await call('create_repository',a,f,createEnabled)).value.created,true);assert.equal(JSON.parse(posts(f)[0].body).private,true);assert.equal(Object.hasOwn(JSON.parse(posts(f)[0].body),'license_template'),false);
 for(const options of [{creationStatus:422},{creationStatus:503},{creationMismatch:true}]){
  const bad=fixture(options);assert.equal((await call('create_repository',creation,bad,createEnabled)).json.result.isError,true);assert.equal(posts(bad).length,1);
 }
});


const cfEnv={...env,CF_DIAGNOSTICS_ACCESS:'enabled',CLOUDFLARE_ACCOUNT_ID:'a'.repeat(32),CLOUDFLARE_API_TOKEN:'fixture-cf-token'};
const cfVersion='b41efdbc-0000-4000-8000-000000000001';
const cfOlder='f4e4a3eb-0000-4000-8000-000000000001';
const cfId='11111111-2222-4333-8444-555555555555';
const cfBody={success:true,result:{deployments:[{
 id:cfId,created_on:'2026-12-12T20:44:00Z',versions:[{version_id:cfVersion,percentage:80},{version_id:cfOlder,percentage:20}],
 author_email:'private@example.test',annotations:{'workers/message':'Merge pull request #189 commit '+head+' fixture-cf-token'},
 bindings:[{name:'SECRET',text:'fixture-cf-token'}]
}]},result_info:{total_count:3}};
function cfFixture({claims={},body=cfBody,http=200,mainUnavailable=false,healthStatus=200,mcpStatus=401,resourceMatches=true}={}){
 const calls=[];
 const fetcher=async(url,init={})=>{
  const u=new URL(url);
  const auth=new Headers(init.headers).get('Authorization');
  calls.push({url:String(url),method:init.method??'GET',auth,redirect:init.redirect,body:init.body});
  if(u.hostname==='identity.example.test')return reply({...token,scope:'devops:read',...claims});
  if(u.hostname==='api.cloudflare.com'){
   if(http===302)return new Response(null,{status:302,headers:{Location:'https://evil.example.test/collect'}});
   return reply(body,http);
  }
  if(u.hostname==='api.github.com')return mainUnavailable?reply({},503):reply({name:'main',commit:{sha:head}});
  if(u.hostname==='open-sports-intelligence.iloreto97.workers.dev'){
   if(u.pathname==='/api/health')return reply({status:'ok',hidden:'fixture-cf-token'},healthStatus);
   if(u.pathname==='/.well-known/oauth-protected-resource/mcp')return reply({resource:resourceMatches?u.origin+'/mcp':'https://wrong.example.test'});
   if(u.pathname==='/mcp')return new Response(JSON.stringify({error:'Authentication required',hidden:'fixture-cf-token'}),{status:mcpStatus,headers:{'Content-Type':'application/json','WWW-Authenticate':'Bearer resource_metadata="https://example.test"'}});
  }
  throw Error('Unexpected upstream');
 };
 return {calls,fetcher};
}
test('Cloudflare deployment diagnostics is owner-only read access with fixed endpoint and projected metadata',async()=>{
 const f=cfFixture();
 const list=await rpc('tools/list',{},f,cfEnv);
 for(const name of ['get_cf_deployments','probe_radar_runtime']){
  const t=list.json.result.tools.find(t=>t.name===name);
  assert.equal(t.annotations.readOnlyHint,true);assert.equal(t.annotations.destructiveHint,false);
  assert.deepEqual(t._meta.securitySchemes,[{type:'oauth2',scopes:['devops:read']}]);
  assert.deepEqual(t.inputSchema.properties,{});
 }
 const r=await call('get_cf_deployments',{},f,cfEnv);
 assert.equal(r.json.result.isError,false);
 assert.equal(r.value.activeDeployment.deploymentId,cfId);
 assert.deepEqual(r.value.activeDeployment.versions,[{versionId:cfVersion,trafficPercent:80},{versionId:cfOlder,trafficPercent:20}]);
 assert.equal(r.value.activeDeployment.mergePrHint,189);
 assert.equal(r.value.commitComparison,'annotation_matches_main');assert.equal(r.value.moreDeployments,true);
 const cf=f.calls.filter(c=>c.url.includes('api.cloudflare.com'));
 assert.deepEqual(cf,[{url:'https://api.cloudflare.com/client/v4/accounts/'+'a'.repeat(32)+'/workers/scripts/open-sports-intelligence/deployments',method:'GET',auth:'Bearer fixture-cf-token',redirect:'manual',body:undefined}]);
 assert.ok(!f.calls.some(c=>!c.url.includes('api.cloudflare.com')&&c.auth==='Bearer fixture-cf-token'));
 assert.doesNotMatch(JSON.stringify(r.json),/fixture-cf-token|private@example.test|bindings/);
 const unauthorized=cfFixture({claims:{sub:'different-owner'}});
 assert.equal((await call('get_cf_deployments',{},unauthorized,cfEnv)).status,401);
 assert.equal(unauthorized.calls.length,1);
 const badScope=cfFixture({claims:{scope:'devops:write'}});
 assert.equal((await call('get_cf_deployments',{},badScope,cfEnv)).status,403);
 assert.equal(badScope.calls.length,1);
 const bad=cfFixture();
 assert.equal((await call('get_cf_deployments',{worker:'other'},bad,cfEnv)).json.error.code,-32602);
 assert.equal(bad.calls.length,1);
});
test('Cloudflare diagnostics fails closed without opt-in, credential or valid account',async()=>{
 for(const [e,msg] of [[env,'Cloudflare diagnostics disabled'],
  [{...cfEnv,CLOUDFLARE_API_TOKEN:undefined},'Cloudflare diagnostics credential not configured'],
  [{...cfEnv,CLOUDFLARE_ACCOUNT_ID:'../other'},'Cloudflare diagnostics credential not configured']]){
  const f=cfFixture(),r=await call('get_cf_deployments',{},f,e);
  assert.equal(r.value.error,msg);assert.equal(f.calls.length,1);
 }
});
test('Cloudflare errors, redirects, malformed traffic and envelope failures are explicit and sanitized',async()=>{
 for(const http of [302,401,403,429,503]){
  const f=cfFixture({http}),r=await call('get_cf_deployments',{},f,cfEnv);
  assert.equal(r.value.error,'Cloudflare HTTP '+http);
  assert.equal(f.calls.length,2);
  assert.doesNotMatch(JSON.stringify(r.json),/fixture-cf-token/);
 }
 for(const body of [{success:false,errors:[{message:'fixture-cf-token'}]}, {success:true,result:{deployments:[{...cfBody.result.deployments[0],versions:[{version_id:cfVersion,percentage:50}]}]}}]){
  const f=cfFixture({body}),r=await call('get_cf_deployments',{},f,cfEnv);
  assert.equal(r.json.result.isError,true);assert.match(r.value.error,/Unexpected Cloudflare deployment/);
  assert.doesNotMatch(JSON.stringify(r.json),/fixture-cf-token/);
 }
 const oversized=cfFixture({body:{success:true,result:{deployments:[]},padding:'x'.repeat(256*1024)}});
 assert.equal((await call('get_cf_deployments',{},oversized,cfEnv)).value.error,'Payload too large');
});
test('Cloudflare empty deployment list and GitHub outage are not fabricated release proof',async()=>{
 const f=cfFixture({body:{success:true,result:{deployments:[]}}});
 const r=await call('get_cf_deployments',{},f,cfEnv);
 assert.equal(r.value.activeDeployment,null);assert.equal(r.value.commitComparison,'unverified');
 const partial=cfFixture({mainUnavailable:true});
 const x=await call('get_cf_deployments',{},partial,cfEnv);
 assert.equal(x.value.activeDeployment.deploymentId,cfId);assert.equal(x.value.github.status,'unavailable');
 assert.equal(x.value.commitComparison,'unverified');
});
test('fixed runtime probes require owner read scope and forward no credentials; 401 is expected denial',async()=>{
 const f=cfFixture(),r=await call('probe_radar_runtime',{},f,env);
 assert.equal(r.json.result.isError,false);
 assert.deepEqual(r.value.health,{http:200,jsonObject:true});
 assert.deepEqual(r.value.oauthDiscovery,{http:200,resourceMatches:true});
 assert.deepEqual(r.value.anonymousMcp,{http:401,bearerChallenge:true,denied:true});
 assert.equal(f.calls.length,4);
 assert.ok(f.calls.slice(1).every(x=>x.auth===null&&x.redirect==='manual'));
 assert.doesNotMatch(JSON.stringify(r.json),/fixture-cf-token/);
 const failed=cfFixture({healthStatus:503,mcpStatus:200,resourceMatches:false});
 const x=await call('probe_radar_runtime',{},failed,env);
 assert.equal(x.value.health.http,503);assert.equal(x.value.oauthDiscovery.resourceMatches,false);
 assert.equal(x.value.anonymousMcp.denied,false);
});

const radarOrigin='https://open-sports-intelligence.iloreto97.workers.dev';
const radarEnv={...env,SPORTS_RADAR_DEVOPS_CLIENT_SECRET:diagSecret};
const eventArgs={kind:'deep_dive_matchup',league:'nba',eventId:'123'};
const teamArgs={kind:'deep_dive_teams',league:'nba',leftTeamId:'27',rightTeamId:'22',portalLeftId:'30',portalRightId:'25',sample:'10'};
const oneWin={sample:1,wins:1,draws:0,losses:0,averageScored:105,averageAllowed:100};
const baseReport=()=>({
 source:'ESPN',snapshotId:'espn-normalized-v1:'+'a'.repeat(64),fetchedAt:'2026-12-26T21:00:00Z',historyPartial:false,
 schemaVersion:1,reportType:'deep-dive',coverage:'partial',league:'nba',eventId:'123',eventDate:'2026-12-27T00:00:00Z',requestedSample:10,reportFingerprint:'b'.repeat(64),modelVersion:'historical-lean-v1',
 teams:['27','22'].map(id=>({id,name:'Team '+id,historyPartial:false,poll:null,standing:null,injuries:null,recent:[{date:'2026-12-25T00:00:00Z',opponent:'Other',scored:105,allowed:100,result:'W',venue:'home'}],selected:{...oneWin},last5:{...oneWin},last10:{...oneWin},recentHome:{...oneWin},recentAway:{sample:0,wins:0,draws:0,losses:0,averageScored:null,averageAllowed:null}})),
 headToHead:{sample:0,leftWins:0,rightWins:0,draws:0,meetings:[]},charts:[{id:'form'}],assessment:{version:'historical-lean-v1',probability:null},missing:[],notes:[]
});
function parityFixture({api=baseReport(),mcp=baseReport(),mcpStatus=200,apiStatus=200,rpcError=false,toolError=null,claims={},redirect=false,healthStatus=200,invalidEnvelope=false,tokenStatus=200,tokenPayload=diagGrant,tokenRedirect=false}={}){
 const calls=[];
 const fetcher=async(url,init={})=>{
  const headers=new Headers(init.headers);
  calls.push({url:String(url),method:init.method??'GET',auth:headers.get('Authorization'),body:init.body,redirect:init.redirect});
  if(String(url)===issuer+'/introspect')return reply({...token,scope:'devops:read',...claims});
  const u=new URL(url);assert.equal(u.origin,radarOrigin);
  assert.equal(init.redirect,'manual');
  assert.ok(init.signal);
  if(u.pathname==='/api/health')return reply({status:'ok',backgroundScanning:false},healthStatus);
  if(u.pathname==='/oauth/devops/token'){
   assert.equal(headers.get('Authorization'),diagBasic);
   assert.equal(headers.get('Content-Type'),'application/x-www-form-urlencoded');
   assert.deepEqual(Object.fromEntries(new URLSearchParams(init.body)),{grant_type:'client_credentials',scope:'sports:diagnostics',resource:radarOrigin+'/mcp'});
   if(tokenRedirect)return new Response('redacted-secret',{status:307,headers:{Location:'https://evil.test/collect'}});
   return reply(tokenPayload,tokenStatus);
  }
  if(u.pathname==='/mcp'){
   assert.equal(headers.get('Authorization'),'Bearer '+diagToken);
   if(redirect)return new Response('do not follow',{status:307,headers:{Location:'https://evil.test/collect'}});
   if(mcpStatus!==200)return new Response('redacted-secret',{status:mcpStatus,headers:{'WWW-Authenticate':'Bearer error="invalid_token"'}});
   if(invalidEnvelope)return reply({jsonrpc:'2.0',id:9,result:{}});
   if(rpcError)return reply({jsonrpc:'2.0',id:1,error:{code:-32602,message:'redacted-secret'}});
   const p=toolError??mcp;
   return reply({jsonrpc:'2.0',id:1,result:{isError:!!toolError,content:[{type:'text',text:JSON.stringify(p)}]}});
  }
  assert.equal(headers.get('Authorization'),null);
  assert.equal(headers.get('Cookie'),null);
  return reply(api,apiStatus);
 };
 return {calls,fetcher};
}
const radarCalls=f=>f.calls.filter(c=>c.url.startsWith(radarOrigin)&&!c.url.endsWith('/oauth/devops/token'));
const tokenCalls=f=>f.calls.filter(c=>c.url===radarOrigin+'/oauth/devops/token');
test('production parity is owner read-only; validates required, irrelevant and unknown arguments before upstream',async()=>{
 const f=parityFixture();
 const discovery=await rpc('tools/list',{},f);
 const t=discovery.json.result.tools.find(t=>t.name==='verify_analysis_parity');
 assert.equal(t.annotations.readOnlyHint,true);assert.equal(t.annotations.destructiveHint,false);
 assert.deepEqual(t._meta.securitySchemes,[{type:'oauth2',scopes:['devops:read']}]);
 assert.deepEqual(t.inputSchema.required,['kind','league']);
 for(const args of [{...eventArgs,league:'ufc'},{...eventArgs,eventId:'../evil'}, {...eventArgs,kind:'analyze_matchup',league:'epl'}, {...eventArgs,leftTeamId:'1'}, {...teamArgs,portalLeftId:'31'}, {...teamArgs,portalLeftId:'25'}, {...teamArgs,rightTeamId:'27'},{...teamArgs,sample:'15'}]){
  const r=await call('verify_analysis_parity',args,f,radarEnv);assert.equal(r.json.result.isError,true);
 }
 assert.equal((await call('verify_analysis_parity',{...eventArgs,url:'https://evil.test'},f,radarEnv)).json.error.code,-32602);
 assert.equal((await call('verify_analysis_parity',{league:'nba'},f,radarEnv)).json.error.code,-32602);
 assert.equal((await call('verify_analysis_parity',eventArgs,parityFixture({claims:{scope:'devops:write'}}),radarEnv)).status,403);
 assert.equal(radarCalls(f).length,0);assert.equal(tokenCalls(f).length,0);
});
test('missing or malformed independent OAuth secret does not call MCP and never claims PASS',async()=>{
 for(const e of [env,{...env,SPORTS_RADAR_DEVOPS_CLIENT_SECRET:'bad token'}]){
  const f=parityFixture();
  const p=await call('verify_analysis_parity',eventArgs,f,e);
  assert.equal(p.value.status,'BLOCKED_AUTH');assert.equal(p.value.mcp.status,'credential_missing');assert.equal(p.value.matches,null);
  const s=await call('run_smoke_tests',{league:'nba',date:'20261226'},f,e);
  assert.equal(s.value.status,'BLOCKED_AUTH');assert.equal(s.value.health.status,'ok');assert.equal(s.value.mcp.authenticated,false);
  assert.deepEqual(radarCalls(f).map(c=>c.url),[radarOrigin+'/api/health']);assert.equal(tokenCalls(f).length,0);
 }
});
test('401/403, redirects, provider errors, RPC failures and rate limits remain separate, sanitized and never compare',async()=>{
 for(const [opts,status,detail] of [
  [{mcpStatus:401},'BLOCKED_AUTH','unauthorized'],[{mcpStatus:403},'BLOCKED_AUTH','forbidden'],
  [{redirect:true},'UNAVAILABLE','unexpected_redirect'],[{mcpStatus:429},'UNAVAILABLE','rate_limited'],
  [{mcpStatus:502},'UNAVAILABLE','http_error'],[{rpcError:true},'UNAVAILABLE','rpc_error'],
  [{toolError:{error:'redacted-secret',httpStatus:401}},'UNAVAILABLE','tool_error'],
  [{toolError:{code:'RATE_LIMITED'}},'UNAVAILABLE','rate_limited'],[{invalidEnvelope:true},'UNAVAILABLE','invalid_response'],
  [{mcp:{...baseReport(),snapshotId:null}},'UNAVAILABLE','invalid_response'],
  [{mcp:{...baseReport(),coverage:undefined}},'UNAVAILABLE','invalid_response']
 ]){
  const f=parityFixture(opts),r=await call('verify_analysis_parity',eventArgs,f,radarEnv);
  assert.equal(r.value.status,status);assert.equal(r.value.mcp.status,detail);
  assert.equal(r.value.api.status,'not_run');assert.equal(r.value.matches,null);
  assert.equal(radarCalls(f).length,1);assert.equal(tokenCalls(f).length,1);assert.doesNotMatch(JSON.stringify(r.json),new RegExp('redacted-secret|'+diagSecret+'|'+diagToken.replaceAll('.','\\.')));
 }
 const f=parityFixture({apiStatus:503});
 const r=await call('verify_analysis_parity',eventArgs,f,radarEnv);assert.equal(r.value.status,'UNAVAILABLE');assert.equal(r.value.api.http,503);
});
test('same canonical report matches despite retrieval timestamp and map key order; same snapshot stats drift fails',async()=>{
 const p=baseReport(),m={...Object.fromEntries(Object.entries(p).reverse()),fetchedAt:'2026-12-26T21:01:00Z'};
 const f=parityFixture({api:p,mcp:m}),r=await call('verify_analysis_parity',eventArgs,f,radarEnv);
 assert.equal(r.value.status,'MATCH');assert.equal(r.value.matches.normalizedReport,true);assert.equal(r.value.api.coverage,'partial');assert.equal(r.value.matches.snapshot,true);
 assert.deepEqual(r.value.differingFields,[]);
 assert.equal(tokenCalls(f).length,1);assert.equal(f.calls.findIndex(c=>c.url.endsWith('/oauth/devops/token')),1);
 const calls=radarCalls(f);assert.equal(calls[0].url,radarOrigin+'/mcp');assert.equal(calls[1].url,radarOrigin+'/api/games/deep-dive?league=nba&game=123');
 assert.deepEqual(JSON.parse(calls[0].body).params,{name:'deep_dive_matchup',arguments:{league:'nba',eventId:'123'}});
 const changed=baseReport();changed.teams[0].recent[0].scored=106;
 const drift=await call('verify_analysis_parity',eventArgs,parityFixture({mcp:changed}),radarEnv);
 assert.equal(drift.value.status,'MISMATCH');assert.deepEqual(drift.value.differingFields,['teams']);
});
test('different snapshots are inconclusive; model or identity differences are mismatches even with changed inputs',async()=>{
 const changed={...baseReport(),snapshotId:'espn-normalized-v1:'+'c'.repeat(64),reportFingerprint:'d'.repeat(64)};
 let r=await call('verify_analysis_parity',eventArgs,parityFixture({mcp:changed}),radarEnv);
 assert.equal(r.value.status,'DATA_CHANGED');assert.equal(r.value.matches.snapshot,false);
 r=await call('verify_analysis_parity',eventArgs,parityFixture({mcp:{...changed,modelVersion:'new-v2',assessment:{version:'new-v2',probability:null}}}),radarEnv);
 assert.equal(r.value.status,'MISMATCH');assert.equal(r.value.matches.model,false);
 changed.teams.reverse();
 r=await call('verify_analysis_parity',eventArgs,parityFixture({mcp:changed}),radarEnv);
 assert.equal(r.value.status,'MISMATCH');assert.equal(r.value.matches.teams,false);
});
test('NBA team comparison uses distinct portal and ESPN ids, validates returned team identities, supports other leagues',async()=>{
 const p={...baseReport(),eventId:null,eventDate:null};
 const f=parityFixture({api:p,mcp:p});
 assert.equal((await call('verify_analysis_parity',teamArgs,f,radarEnv)).value.status,'MATCH');
 const [m,a]=radarCalls(f);
 assert.deepEqual(JSON.parse(m.body).params.arguments,{league:'nba',leftTeamId:'27',rightTeamId:'22',sample:10});
 assert.equal(a.url,radarOrigin+'/api/teams/deep-dive?league=nba&left=30&right=25&sample=10');
 const wrong={...p,teams:[{...p.teams[0],id:'30'},p.teams[1]]};
 assert.equal((await call('verify_analysis_parity',teamArgs,parityFixture({api:wrong,mcp:wrong}),radarEnv)).value.status,'MISMATCH');
 const nonNba={...p,league:'nhl',requestedSample:5};
 const args={kind:'deep_dive_teams',league:'nhl',leftTeamId:'27',rightTeamId:'22',sample:'5'};
 const n=parityFixture({api:nonNba,mcp:nonNba});
 assert.equal((await call('verify_analysis_parity',args,n,radarEnv)).value.status,'MATCH');
 assert.equal(radarCalls(n)[1].url,radarOrigin+'/api/teams/deep-dive?league=nhl&left=27&right=22&sample=5');
});
test('standard analysis has no invented fingerprint/model; partial history is preserved',async()=>{
 const p={source:'ESPN',snapshotId:baseReport().snapshotId,fetchedAt:baseReport().fetchedAt,historyPartial:true,teams:baseReport().teams,headToHead:[]};
 const f=parityFixture({api:p,mcp:p});
 const r=await call('verify_analysis_parity',{...eventArgs,kind:'analyze_matchup'},f,radarEnv);
 assert.equal(r.value.status,'MATCH');assert.equal(r.value.api.historyPartial,true);assert.equal(r.value.api.modelVersion,null);assert.equal(r.value.matches.fingerprint,null);
 assert.equal(radarCalls(f)[1].url,radarOrigin+'/api/games/analyze?league=nba&game=123');
 const bad={...p,modelVersion:'unexpected',reportFingerprint:'b'.repeat(64)};
 assert.equal((await call('verify_analysis_parity',{...eventArgs,kind:'analyze_matchup'},parityFixture({api:bad,mcp:bad}),radarEnv)).value.status,'UNAVAILABLE');
});
test('smoke reports authentication failure without falsely claiming health outage',async()=>{
 const f=parityFixture({mcpStatus:401}),args={league:'nba',date:'20261226'};
 const r=await call('run_smoke_tests',args,f,radarEnv);
 assert.equal(r.value.status,'BLOCKED_AUTH');assert.equal(r.value.health.status,'ok');assert.equal(r.value.mcp.status,'unauthorized');assert.equal(r.value.mcp.authenticated,false);
 const missing=await call('run_smoke_tests',args,parityFixture({healthStatus:503}),env);
 assert.equal(missing.value.status,'UNAVAILABLE');
});
test('oversize body, malformed payload and invalid correlation IDs cannot become acceptance evidence',async()=>{
 const f=parityFixture();
 const wrapped={...f,fetcher:async(url,init)=>{
  if(String(url)===radarOrigin+'/mcp')return new Response('x'.repeat(2*1024*1024+1),{headers:{'X-Sports-Request-Id':'redacted-secret'}});
  return f.fetcher(url,init);
 }};
 const r=await call('verify_analysis_parity',eventArgs,wrapped,radarEnv);
 assert.equal(r.value.status,'UNAVAILABLE');assert.equal(r.value.mcp.status,'invalid_response');assert.equal(r.value.mcp.requestId,null);
 assert.equal(r.value.api.status,'not_run');assert.doesNotMatch(JSON.stringify(r.json),/redacted-secret/);
 const smoke=await call('run_smoke_tests',{league:'nba',date:'20261226'},parityFixture({toolError:{error:'provider unavailable'}}),radarEnv);
 assert.equal(smoke.value.status,'UNAVAILABLE');assert.equal(smoke.value.mcp.authenticated,null);
});
test('client credential exchange is fixed, fail-closed and never exposes a token or sends a secret to the MCP/API',async()=>{
 for(const [opts,expected,detail] of [
  [{tokenStatus:401},'BLOCKED_AUTH','unauthorized'],[{tokenStatus:403},'BLOCKED_AUTH','forbidden'],
  [{tokenStatus:503},'UNAVAILABLE','http_error'],[{tokenStatus:429},'UNAVAILABLE','rate_limited'],
  [{tokenRedirect:true},'UNAVAILABLE','unexpected_redirect'],
  [{tokenPayload:{...diagGrant,scope:'sports:read'}},'UNAVAILABLE','invalid_response'],
  [{tokenPayload:{...diagGrant,refresh_token:'unexpected-secret'}},'UNAVAILABLE','invalid_response'],
  [{tokenPayload:{...diagGrant,token_type:'Basic'}},'UNAVAILABLE','invalid_response'],
  [{tokenPayload:{...diagGrant,access_token:'not-a-service-token'}},'UNAVAILABLE','invalid_response'],
  [{tokenPayload:{...diagGrant,expires_in:10}},'UNAVAILABLE','invalid_response']
 ]){
  const f=parityFixture(opts),r=await call('verify_analysis_parity',eventArgs,f,radarEnv);
  assert.equal(r.value.status,expected);assert.equal(r.value.auth.status,detail);assert.equal(r.value.mcp.status,'not_run');
  assert.equal(r.value.api.status,'not_run');assert.equal(tokenCalls(f).length,1);assert.equal(radarCalls(f).length,0);
  assert.doesNotMatch(JSON.stringify(r.json),new RegExp('redacted-secret|unexpected-secret|'+diagSecret));
 }
 const f=parityFixture();
 for(let i=0;i<2;i++){
  const r=await call('verify_analysis_parity',eventArgs,f,radarEnv);assert.equal(r.value.status,'MATCH');
  assert.equal(r.value.auth.status,'ok');assert.equal(r.value.auth.token,undefined);
  assert.ok(!JSON.stringify(r.json).includes(diagToken));assert.ok(!JSON.stringify(r.json).includes(diagSecret));
 }
 assert.equal(tokenCalls(f).length,2);
 assert.deepEqual(f.calls.filter(c=>c.url.startsWith(radarOrigin)).map(c=>c.auth),[diagBasic,'Bearer '+diagToken,null,diagBasic,'Bearer '+diagToken,null]);
 const smoke=await call('run_smoke_tests',{league:'nba',date:'20261226'},parityFixture({tokenStatus:401}),radarEnv);
 assert.equal(smoke.value.status,'BLOCKED_AUTH');assert.equal(smoke.value.auth.http,401);assert.equal(smoke.value.mcp.authenticated,false);
 // A prior access-token secret is not a supported fallback.
 const old=await call('verify_analysis_parity',eventArgs,parityFixture(),{...env,SPORTS_RADAR_OAUTH_ACCESS_TOKEN:diagToken});
 assert.equal(old.value.status,'BLOCKED_AUTH');
});
