// Private owner-only DevOps MCP; never mount on the public Sports Radar worker.
const REPO = 'iLoreto/open-sports-intelligence';
const GITHUB_API = 'https://api.github.com';
const API = GITHUB_API + '/repos/' + REPO;
const OWNER_LOGIN = 'iLoreto', OWNER_ID = 6209829;
const RADAR = 'https://open-sports-intelligence.iloreto97.workers.dev';
const READ = 'devops:read', WRITE = 'devops:write';
const headers = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const versions = ['2025-11-25','2025-06-18','2025-03-26'];
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const sha = s => typeof s === 'string' && /^[0-9a-f]{40}$/.test(s);
const branchName = s => typeof s === 'string' && s.length <= 160 && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(s) && !s.includes('..') && s.split('/').every(p => p && !p.startsWith('.') && !p.endsWith('.') && !p.endsWith('.lock'));
const removable = s => branchName(s) && /^(feature|fix|docs|ui|chore|test|hotfix|refactor)\/.+$/.test(s);
const day = s => typeof s === 'string' && /^\d{8}$/.test(s) && !Number.isNaN(Date.parse(s.slice(0,4)+'-'+s.slice(4,6)+'-'+s.slice(6)+'T00:00:00Z')) && new Date(s.slice(0,4)+'-'+s.slice(4,6)+'-'+s.slice(6)+'T00:00:00Z').toISOString().slice(0,10).replaceAll('-','')===s;
const json = (value,status=200,extra={}) => Response.json(value,{status,headers:{...headers,...extra}});
const fail = message => {throw new Error(message);};
const str = {type:'string'};
const schemas = [
 ['list_branches','List all branches within the owner repository, with protection and tip SHA.',{},false],
 ['compare_branches','Compare a branch against main; does not alter refs.',{branch:str},false],
 ['plan_branch_deletion','Check merged ancestry, branch protection and open PRs; produce exact confirmation.',{branch:str},false],
 ['delete_branch','Request owner-approved deletion of ONE merged branch via a SHA-leased GitHub Actions job. Dispatch is not deletion. Never call without explicit owner authorization for the exact branch and SHA.',{branch:str,expected_sha:str,confirmation:str},true],
 ['update_repository_description','Update repository About description after explicit owner authorization for the exact old and new text.',{expected_description:str,description:str,confirmation:str},true],
 ['create_repository','Create one new repository under iLoreto only. Require explicit owner approval for the exact name, visibility, license and description. No updates to existing repositories. Do not retry an uncertain result.',{name:str,description:str,visibility:{type:'string',enum:['public','private']},license:{type:'string',enum:['mit','none']},confirmation:str},true],
 ['get_deployment_status','Return GitHub deployment records and status; not proof of live Cloudflare health.',{},false],
 ['get_cf_deployments','Read active Cloudflare deployment, traffic split and recent deployment IDs for the fixed Sports Radar Worker; compare independent GitHub main SHA. Requires configured read-only Cloudflare token. Does not modify or deploy.',{},false],
 ['probe_radar_runtime','Probe fixed production health, OAuth resource discovery and unauthenticated MCP challenge; never forward credentials or claim authenticated tool acceptance.',{},false],
 ['run_smoke_tests','Probe the fixed Sports Radar production health and scoreboard MCP using the selected league/date.',{league:{type:'string',enum:['nba','nhl','champions']},date:str},false]
];
const tools = schemas.map(([name,description,properties,write])=>({name,description,inputSchema:{type:'object',properties,required:Object.keys(properties),additionalProperties:false},annotations:{readOnlyHint:!write,destructiveHint:write,idempotentHint:!write,openWorldHint:true},_meta:{securitySchemes:[{type:'oauth2',scopes:write?[READ,WRITE]:[READ]}]}}));
function settings(e) {
 if(e.DEVOPS_ACCESS!=='enabled') return false;
 for(const k of ['RESOURCE_URL','OAUTH_ISSUER','OAUTH_INTROSPECTION_URL','OAUTH_INTROSPECTION_CLIENT_ID','OAUTH_INTROSPECTION_SECRET','OWNER_SUB','GITHUB_READ_TOKEN']) if(typeof e[k]!=='string'||!e[k])return false;
 try {for(const k of ['RESOURCE_URL','OAUTH_ISSUER','OAUTH_INTROSPECTION_URL']){const u=new URL(e[k]);if(u.protocol!=='https:'||u.username||u.password||u.hash||u.search)return false;}return new URL(e.RESOURCE_URL).pathname==='/mcp';}catch{return false;}
}
const metaUrl = e => new URL('/.well-known/oauth-protected-resource/mcp',e.RESOURCE_URL).href;
const challenge = (e,scope=READ,error='invalid_token') => 'Bearer resource_metadata="'+metaUrl(e)+'", scope="'+scope+'", error="'+error+'"';
async function bounded(r,max=1024*1024) {
 if(!r.body)fail('Missing response body');
 const reader=r.body.getReader(), decoder=new TextDecoder();let n=0,s='';
 try{while(true){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>max){await reader.cancel();fail('Payload too large');}s+=decoder.decode(value,{stream:true});}return JSON.parse(s+decoder.decode());}finally{reader.releaseLock();}
}
async function authenticate(req,e,fetcher){
 const m=(req.headers.get('Authorization')||'').match(/^Bearer ([A-Za-z0-9._~+\/=-]{1,8192})$/i);if(!m)return null;
 const form=new URLSearchParams({token:m[1],token_type_hint:'access_token'});
 const basic=btoa(encodeURIComponent(e.OAUTH_INTROSPECTION_CLIENT_ID)+':'+encodeURIComponent(e.OAUTH_INTROSPECTION_SECRET));
 const r=await fetcher(e.OAUTH_INTROSPECTION_URL,{method:'POST',headers:{Authorization:'Basic '+basic,'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},body:form,redirect:'manual',signal:AbortSignal.timeout(8000)});
 if(!r.ok)fail('Authentication provider unavailable');
 const p=await bounded(r,32768);const now=Math.floor(Date.now()/1000);
 if(!object(p)||p.active!==true||p.iss!==e.OAUTH_ISSUER||p.sub!==e.OWNER_SUB||!Number.isFinite(p.exp)||p.exp<=now||(p.nbf!==undefined&&(!Number.isFinite(p.nbf)||p.nbf>now))||!(p.aud===e.RESOURCE_URL||(Array.isArray(p.aud)&&p.aud.includes(e.RESOURCE_URL))))return null;
 if(e.OAUTH_ALLOWED_CLIENT_ID&&p.client_id!==e.OAUTH_ALLOWED_CLIENT_ID)return null;
 return new Set(typeof p.scope==='string'?p.scope.split(/\s+/):[]);
}
function gh(e,fetcher,token=e.GITHUB_READ_TOKEN,base=API) {
 if(!token)fail('GitHub credential not configured');
 return async (path,method='GET',body)=>{
  const r=await fetcher(base+path,{method,headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'iloreto-devops-mcp','Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'manual',signal:AbortSignal.timeout(12000)});
  if(!r.ok)fail('GitHub HTTP '+r.status);
  return r.status===204?null:bounded(r);
 };
}
const branchPath = b => '/branches/'+encodeURIComponent(b);
async function comparison(b,read){
 if(!branchName(b))fail('Invalid branch');
 const [repo,branch,compare]=await Promise.all([read(''),read(branchPath(b)),read('/compare/main...'+encodeURIComponent(b))]);
 if(repo.default_branch!=='main'||branch.name!==b||!sha(branch.commit?.sha)||!Number.isInteger(compare.ahead_by)||!Number.isInteger(compare.behind_by)||typeof branch.protected!=='boolean')fail('Unexpected repository or branch response');
 return {repository:REPO,branch:b,head_sha:branch.commit.sha,protected:branch.protected,default_branch:repo.default_branch,ahead_by:compare.ahead_by,behind_by:compare.behind_by,status:compare.status};
}
async function plan(b,read){
 if(!removable(b))fail('Branch not in removable namespace');
 const c=await comparison(b,read);
 const prs=await read('/pulls?state=open&per_page=1&head='+encodeURIComponent('iLoreto:'+b));
 if(!Array.isArray(prs))fail('Unexpected PR response');
 const eligible=!c.protected&&c.ahead_by===0&&['behind','identical'].includes(c.status)&&prs.length===0;
 return {...c,open_pr:prs.length>0,eligible,confirmation:eligible?'DELETE '+b+' AT '+c.head_sha:null,reason:eligible?'Merged branch; owner confirmation and workflow lease required':'Protected, divergent or open PR; review manually'};
}
const audit=(action,outcome,details={})=>console.log(JSON.stringify({service:'iloreto-devops',action,outcome,repository:REPO,at:new Date().toISOString(),...details}));
// Only a server-configured account and fixed Worker are reachable. The API
// token never leaves this origin; responses are projected, not forwarded raw.
const CF_WORKER='open-sports-intelligence';
const CF_API='https://api.cloudflare.com/client/v4';
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
const timestamp=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}T/.test(s)&&Number.isFinite(Date.parse(s));
async function cfDeployments(e,fetcher,read){
 if(e.CF_DIAGNOSTICS_ACCESS!=='enabled')fail('Cloudflare diagnostics disabled');
 if(typeof e.CLOUDFLARE_ACCOUNT_ID!=='string'||!/^[a-f0-9]{32}$/i.test(e.CLOUDFLARE_ACCOUNT_ID)||
    typeof e.CLOUDFLARE_API_TOKEN!=='string'||!/^[A-Za-z0-9._-]{1,512}$/.test(e.CLOUDFLARE_API_TOKEN))
  fail('Cloudflare diagnostics credential not configured');
 const url=CF_API+'/accounts/'+e.CLOUDFLARE_ACCOUNT_ID+'/workers/scripts/'+CF_WORKER+'/deployments';
 const fetchedAt=new Date().toISOString();
 const r=await fetcher(url,{method:'GET',headers:{Authorization:'Bearer '+e.CLOUDFLARE_API_TOKEN,Accept:'application/json'},
   redirect:'manual',signal:AbortSignal.timeout(12000)});
 if(!r.ok)fail('Cloudflare HTTP '+r.status);
 const p=await bounded(r,256*1024);
 if(!object(p)||p.success!==true||!object(p.result)||!Array.isArray(p.result.deployments))
  fail('Unexpected Cloudflare deployment response');
 const normalize=d=>{
  if(!object(d)||!uuid(d.id)||!timestamp(d.created_on)||!Array.isArray(d.versions)||
     !d.versions.length||d.versions.length>20)fail('Unexpected Cloudflare deployment record');
  const versions=d.versions.map(v=>{
   if(!object(v)||!uuid(v.version_id)||typeof v.percentage!=='number'||!Number.isFinite(v.percentage)||v.percentage<0||v.percentage>100)
    fail('Unexpected Cloudflare deployment record');
   return {versionId:v.version_id,trafficPercent:v.percentage};
  });
  if(new Set(versions.map(v=>v.versionId)).size!==versions.length||Math.abs(versions.reduce((n,v)=>n+v.trafficPercent,0)-100)>0.001)
   fail('Unexpected Cloudflare deployment record');
  // Never emit raw annotations, author email, account ID or untrusted text.
  // Extract limited structured hints only, not proof of the deployed commit.
  const message=typeof d.annotations?.['workers/message']==='string'?d.annotations['workers/message'].slice(0,1000):'';
  const pr=message.match(/\bMerge pull request #(\d{1,9})\b/i);
  const commit=message.match(/\bcommit(?:\s+sha)?[\s:=]+([a-f0-9]{40})\b/i);
  return {deploymentId:d.id,createdOn:d.created_on,versions,
   mergePrHint:pr?Number(pr[1]):null,commitShaHint:commit?commit[1].toLowerCase():null};
 };
 // The API documents first entry as the deployment actively serving traffic.
 const rows=p.result.deployments.slice(0,5).map(normalize);
 const active=rows[0]??null;
 let mainSha=null,githubStatus='unavailable';
 try{
  const b=await read('/branches/main');
  if(b?.name==='main'&&sha(b.commit?.sha)){mainSha=b.commit.sha;githubStatus='retrieved';}
 }catch{/* Cloudflare evidence remains useful if GitHub is unavailable. */}
 return {worker:CF_WORKER,fetchedAt,source:'Cloudflare Workers Deployments API',
  activeDeployment:active,recentDeployments:rows,returnedDeployments:rows.length,
  moreDeployments:p.result.deployments.length>rows.length||(Number.isInteger(p.result_info?.total_count)&&p.result_info.total_count>rows.length),
  github:{repository:REPO,mainSha,status:githubStatus},
  commitComparison:active?.commitShaHint&&mainSha?(active.commitShaHint===mainSha?'annotation_matches_main':'annotation_differs_from_main'):'unverified',
  coverage:'Direct Cloudflare deployment metadata; first entry is active. Version IDs are not Git SHAs. Annotation hints are not verified build provenance. Runtime health, metrics, logs and authenticated MCP tools are not checked.'};
}
async function probeRadar(fetcher){
 const at=new Date().toISOString();
 const request=async(path,init={})=>{
  try{return await fetcher(RADAR+path,{...init,redirect:'manual',signal:AbortSignal.timeout(12000)});}
  catch{return null;}
 };
 const health=await request('/api/health');
 let healthJson=false;
 if(health?.ok){try{healthJson=object(await bounded(health,65536));}catch{}}
 const metadata=await request('/.well-known/oauth-protected-resource/mcp');
 let resourceMatches=false;
 if(metadata?.ok){try{const p=await bounded(metadata,32768);resourceMatches=p?.resource===RADAR+'/mcp';}catch{}}
 const rpc=await request('/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-11-25'},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})});
 const challenge=rpc?.headers.get('WWW-Authenticate')??'';
 return {worker:CF_WORKER,fetchedAt:at,health:{http:health?.status??null,jsonObject:healthJson},
  oauthDiscovery:{http:metadata?.status??null,resourceMatches},
  anonymousMcp:{http:rpc?.status??null,bearerChallenge:/^Bearer\b/i.test(challenge),denied:rpc?.status===401||rpc?.status===403},
  coverage:'Fixed anonymous transport probes only. 401 with Bearer challenge is expected; no authenticated tool call, build identity or runtime error rate verified.'};
}
async function execute(name,a,e,fetcher){
 const read=gh(e,fetcher);
 switch(name){
 case 'list_branches':{
  const rows=[];for(let page=1;page<=10;page++){const r=await read('/branches?per_page=100&page='+page);if(!Array.isArray(r))fail('Unexpected branches response');for(const x of r){if(!branchName(x.name)||!sha(x.commit?.sha)||typeof x.protected!=='boolean')fail('Unexpected branch record');rows.push({branch:x.name,head_sha:x.commit.sha,protected:x.protected});}if(r.length<100)return {repository:REPO,branches:rows,complete:true};}return {repository:REPO,branches:rows,complete:false};
 }
 case 'compare_branches':return comparison(a.branch,read);
 case 'plan_branch_deletion':return plan(a.branch,read);
 case 'delete_branch':{
  if(e.DEVOPS_WRITES!=='enabled')fail('Writes disabled');
  if(!sha(a.expected_sha)||!removable(a.branch)||a.confirmation!=='DELETE '+a.branch+' AT '+a.expected_sha)fail('Exact owner confirmation required');
  const p=await plan(a.branch,read);if(!p.eligible||p.head_sha!==a.expected_sha)fail('Branch not eligible or tip changed');
  const gate=await read('/environments/devops-owner');
  if(!Array.isArray(gate.protection_rules)||!gate.protection_rules.some(r=>r.type==='required_reviewers'&&r.reviewers?.length===1&&r.reviewers[0]?.type==='User'&&r.reviewers[0]?.reviewer?.login==='iLoreto'&&r.prevent_self_review===false))fail('Owner approval environment not configured');
  const request_id=crypto.randomUUID();
  if(!e.GITHUB_ACTIONS_TOKEN)fail('GitHub credential not configured');
  await gh(e,fetcher,e.GITHUB_ACTIONS_TOKEN)('/actions/workflows/devops-mcp.yml/dispatches','POST',{ref:'main',inputs:{branch:a.branch,expected_sha:a.expected_sha,request_id}});
  audit(name,'dispatched',{branch:a.branch,expected_sha:a.expected_sha,request_id});
  return {state:'dispatched',deleted:false,branch:a.branch,request_id,workflow:'https://github.com/'+REPO+'/actions/workflows/devops-mcp.yml',note:'Verify workflow completion and branch absence. Owner environment approval is required.'};
 }
 case 'update_repository_description':{
  if(e.DEVOPS_WRITES!=='enabled'||e.DEVOPS_METADATA_WRITES!=='enabled')fail('Metadata writes disabled');
  if(typeof a.description!=='string'||a.description.length>350||!a.description.trim()||/[\x00-\x1f\x7f]/.test(a.description)||typeof a.expected_description!=='string'||a.expected_description.length>350||a.confirmation!=='UPDATE DESCRIPTION TO '+a.description)fail('Invalid description or confirmation');
  const current=await read('');if((current.description??'')!==a.expected_description||current.default_branch!=='main')fail('Repository description changed');
  if(!e.GITHUB_METADATA_TOKEN)fail('GitHub credential not configured');
  const updated=await gh(e,fetcher,e.GITHUB_METADATA_TOKEN)('','PATCH',{description:a.description});
  if(updated?.description!==a.description)fail('Description update not verified');
  audit(name,'updated');return {repository:REPO,description:updated.description,updated:true};
 }
 case 'create_repository':{
  if(e.DEVOPS_WRITES!=='enabled'||e.DEVOPS_REPOSITORY_CREATION!=='enabled')fail('Repository creation disabled');
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(a.name)||a.name.endsWith('.')||a.name.toLowerCase().endsWith('.git')||!a.description.trim()||a.description.length>350||/[\x00-\x1f\x7f]/.test(a.description)||!['public','private'].includes(a.visibility)||!['mit','none'].includes(a.license))fail('Invalid repository parameters');
  const expected='CREATE '+OWNER_LOGIN+'/'+a.name+' '+a.visibility+' LICENSE '+a.license+' DESCRIPTION '+a.description;
  if(a.confirmation!==expected)fail('Exact owner confirmation required');
  if(!e.GITHUB_REPOSITORY_CREATION_TOKEN)fail('GitHub credential not configured');
  const create=gh(e,fetcher,e.GITHUB_REPOSITORY_CREATION_TOKEN,GITHUB_API);
  const identity=await create('/user');
  if(identity?.id!==OWNER_ID||identity?.login?.toLowerCase()!==OWNER_LOGIN.toLowerCase())fail('Repository creation credential owner mismatch');
  // GitHub POST refuses duplicate repository names. Never patch an existing repository or retry a failed/uncertain POST.
  const result=await create('/user/repos','POST',{name:a.name,description:a.description,private:a.visibility==='private',auto_init:true,...(a.license==='mit'?{license_template:'mit'}:{}),has_issues:true,has_wiki:false});
  if(!Number.isSafeInteger(result?.id)||result?.owner?.id!==OWNER_ID||result?.full_name?.toLowerCase()!==(OWNER_LOGIN+'/'+a.name).toLowerCase()||result?.private!==(a.visibility==='private')||result?.description!==a.description)fail('Repository creation response not verified');
  audit(name,'created',{new_repository:result.full_name,repository_id:result.id,visibility:a.visibility});
  return {created:true,repository:result.full_name,id:result.id,visibility:a.visibility,url:'https://github.com/'+OWNER_LOGIN+'/'+a.name,default_branch:result.default_branch??null,requested_license:a.license,note:'Verify initialized files and grant the GitHub connector access separately if needed.'};
 }
 case 'get_cf_deployments':return cfDeployments(e,fetcher,read);
 case 'probe_radar_runtime':return probeRadar(fetcher);
 case 'get_deployment_status':{
  const d=await read('/deployments?per_page=5');if(!Array.isArray(d))fail('Unexpected deployments response');
  const deployments=await Promise.all(d.map(async x=>{if(!Number.isSafeInteger(x.id))fail('Invalid deployment ID');const s=await read('/deployments/'+x.id+'/statuses?per_page=1');return {id:x.id,environment:x.environment,sha:x.sha,created_at:x.created_at,status:s?.[0]?.state??null};}));return {deployments,coverage:'GitHub deployment records only; not a direct Cloudflare status check'};
 }
 case 'run_smoke_tests':{
  if(!['nba','nhl','champions'].includes(a.league)||!day(a.date))fail('Invalid league or date');
  const health=await fetcher(RADAR+'/api/health',{redirect:'manual',signal:AbortSignal.timeout(12000)});
  if(!health.ok)fail('Sports Radar health HTTP '+health.status);
  const h=await bounded(health,65536);
  const r=await fetcher(RADAR+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2025-11-25'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'get_scoreboard',arguments:{league:a.league,date:a.date}}}),redirect:'manual',signal:AbortSignal.timeout(15000)});
  if(!r.ok)fail('Sports Radar MCP HTTP '+r.status);
  const rpc=await bounded(r,2*1024*1024);if(rpc.error||rpc.result?.isError||rpc.id!==1)fail('Sports Radar MCP tool failed');
  const payload=JSON.parse(rpc.result?.content?.[0]?.text??'null');
  if(!Array.isArray(payload?.data?.events)||typeof payload.source!=='string'||typeof payload.fetchedAt!=='string')fail('Sports Radar response invalid');
  return {health:{http:health.status,backgroundScanning:h.backgroundScanning??null},mcp:{http:r.status,events:payload.data.events.length,source:payload.source,fetchedAt:payload.fetchedAt},coverage:'Empty events are not proof of no fixtures'};
 }
 default:fail('Unknown tool');
 }
}
export async function handle(req,e,fetcher=fetch){
 if(!settings(e))return json({error:'Service not configured or disabled'},503);
 const url=new URL(req.url),resource=new URL(e.RESOURCE_URL);
 if(url.origin!==resource.origin)return json({error:'Invalid resource'},404);
 if(url.pathname==='/.well-known/oauth-protected-resource/mcp'||url.pathname==='/.well-known/oauth-protected-resource')return req.method==='GET'?json({resource:e.RESOURCE_URL,authorization_servers:[e.OAUTH_ISSUER],scopes_supported:[READ,WRITE],bearer_methods_supported:['header']}):json({error:'Method not allowed'},405);
 if(url.pathname!=='/mcp')return json({error:'Not found'},404);
 const origin=req.headers.get('Origin');if(origin&&origin!==resource.origin&&origin!==e.ALLOWED_ORIGIN)return json({error:'Forbidden origin'},403);
 if(req.method!=='POST')return json({error:'Method not allowed'},405,{Allow:'POST'});
 let scopes;try{scopes=await authenticate(req,e,fetcher);}catch{return json({error:'Authentication service unavailable'},503);}
 if(!scopes)return json({error:'Authentication required'},401,{'WWW-Authenticate':challenge(e)});
 return handleAuthorized(req,e,scopes,fetcher);
}
// Called only by a verified authorization boundary, never by a public route directly.
export async function handleAuthorized(req,e,scopes,fetcher=fetch){
 if(e.DEVOPS_ACCESS!=='enabled'||!e.GITHUB_READ_TOKEN)return json({error:'Service not configured or disabled'},503);
 const url=new URL(req.url);
 if(url.href!==e.RESOURCE_URL)return json({error:'Invalid resource'},404);
 if(req.method!=='POST')return json({error:'Method not allowed'},405,{Allow:'POST'});
 const origin=req.headers.get('Origin');if(origin&&origin!==url.origin&&origin!==e.ALLOWED_ORIGIN)return json({error:'Forbidden origin'},403);
 if(!scopes.has(READ))return json({error:'Insufficient scope'},403,{'WWW-Authenticate':challenge(e,READ,'insufficient_scope')});
 if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get('Content-Type')||''))return json({error:'Expected application/json'},415);
 const v=req.headers.get('MCP-Protocol-Version');if(v&&!versions.includes(v))return json({error:'Unsupported protocol'},400);
 let msg;try{msg=await bounded(req,16384);}catch{return json({error:'Invalid or oversized request'},400);}
 if(!object(msg)||msg.jsonrpc!=='2.0'||typeof msg.method!=='string'||(Object.hasOwn(msg,'id')&&!['string','number'].includes(typeof msg.id)))return json({error:'Invalid JSON-RPC request'},400);
 if(!Object.hasOwn(msg,'id'))return new Response(null,{status:202,headers});
 const reply=result=>json({jsonrpc:'2.0',id:msg.id,result});
 const error=(code,message)=>json({jsonrpc:'2.0',id:msg.id,error:{code,message}});
 if(msg.method==='initialize')return typeof msg.params?.protocolVersion==='string'?reply({protocolVersion:versions.includes(msg.params.protocolVersion)?msg.params.protocolVersion:versions[0],capabilities:{tools:{}},serverInfo:{name:'iloreto-devops',version:'0.1.0'},instructions:'Private owner-only repository maintenance and read-only Cloudflare deployment diagnostics. Never invoke write tools without explicit owner approval for exact inputs. Do not treat workflow dispatch as deletion or deployment metadata as runtime acceptance.'}):error(-32602,'Missing protocol version');
 if(msg.method==='ping')return reply({});
 if(msg.method==='tools/list')return reply({tools});
 if(msg.method!=='tools/call')return error(-32601,'Method not found');
 const def=schemas.find(x=>x[0]===msg.params?.name),a=msg.params?.arguments??{};
 if(!def||!object(a)||Object.keys(a).length!==Object.keys(def[2]).length||Object.keys(def[2]).some(k=>!Object.hasOwn(a,k)||typeof a[k]!=='string'))return error(-32602,'Invalid tool arguments');
 if(def[3]&&!scopes.has(WRITE))return json({error:'Insufficient scope'},403,{'WWW-Authenticate':challenge(e,READ+' '+WRITE,'insufficient_scope')});
 try{const value=await execute(def[0],a,e,fetcher);return reply({content:[{type:'text',text:JSON.stringify(value)}],isError:false});}catch(err){audit(def[0],'failed');const message=err instanceof Error?err.message:'';const safe=/^(GitHub HTTP \d+|Sports Radar (?:health|MCP) HTTP \d+|Invalid branch|Branch not in removable namespace|Unexpected repository or branch response|Unexpected PR response|Unexpected branches response|Unexpected branch record|Writes disabled|Exact owner confirmation required|Branch not eligible or tip changed|Metadata writes disabled|Repository creation disabled|Invalid repository parameters|Repository creation credential owner mismatch|Repository creation response not verified|Invalid description or confirmation|Repository description changed|Description update not verified|GitHub credential not configured|Owner approval environment not configured|Unexpected deployments response|Invalid deployment ID|Cloudflare diagnostics disabled|Cloudflare diagnostics credential not configured|Cloudflare HTTP \d+|Unexpected Cloudflare deployment response|Unexpected Cloudflare deployment record|Invalid league or date|Sports Radar MCP tool failed|Sports Radar response invalid|Payload too large|Missing response body)$/.test(message)?message:'Upstream request failed';return reply({content:[{type:'text',text:JSON.stringify({error:safe})}],isError:true});}
}
export default {fetch(request,env){return handle(request,env);}};
