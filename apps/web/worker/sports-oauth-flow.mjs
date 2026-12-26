import { handleMcp } from './mcp.ts';
// Adapted from the deployed DevOps owner consent/PKCE flow. No repository permissions.

// Fixed deployment/client and privileged identity. Never trust Host or callback query parameters for redirects.
export const ORIGIN='https://open-sports-intelligence.iloreto97.workers.dev';
export const RESOURCE=ORIGIN+'/mcp';
const OWNER_ID=6209829;
const OWNER_LOGIN='iLoreto';
const CLIENT_ID='https://chatgpt.com/oauth/client.json';
const CLIENT_REDIRECT='https://chatgpt.com/connector_platform_oauth_redirect';
const READ='sports:read';
// Opt-in only. The owner-controlled flag is checked on every callback and
// request, so turning it off also revokes use of previously issued free grants.
const freeConfigured=e=>e?.SPORTS_FREE_ACCESS==='enabled'&&
 typeof e.SPORTS_FREE_USER_LIMIT?.limit==='function'&&typeof e.SPORTS_FREE_SERVICE_LIMIT?.limit==='function';
const validGithubIdentity=u=>Number.isSafeInteger(u?.id)&&u.id>0&&typeof u.login==='string'&&u.login.trim().length>0&&u.login.length<=128;
const validFreeId=id=>typeof id==='string'&&/^[1-9][0-9]{0,15}$/.test(id)&&Number.isSafeInteger(Number(id))&&String(Number(id))===id&&id!==String(OWNER_ID);

const escapeHtml=s=>String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const response=(message,status=400,extraHeaders={})=>new Response(message,{status,headers:{...extraHeaders,'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"}});
export const configured=e=>!!(e?.MONEYPUCK_GATEWAY_ACCESS==='enabled'&&credential(e.SPORTS_GITHUB_CLIENT_ID)&&credential(e.SPORTS_GITHUB_CLIENT_SECRET)&&e.OAUTH_KV&&e.MONEYPUCK_MCP);
export const isSportsOAuthPath=path=>['/mcp','/authorize','/callback','/oauth/token','/.well-known/oauth-authorization-server','/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/mcp'].includes(path);
export const owner=u=>u?.id===OWNER_ID&&typeof u.login==='string'&&u.login.toLowerCase()===OWNER_LOGIN.toLowerCase();
export const allowedClient=r=>r?.clientId===CLIENT_ID&&r.redirectUri===CLIENT_REDIRECT;
const allowedScopes=r=>Array.isArray(r?.scope)&&r.scope.every(s=>s===READ);
const grantedScopes=()=>[READ];
const redirect=(url,headers,status=302)=>{headers.set('Location',url);headers.set('Cache-Control','no-store');return new Response(null,{status,headers});};
const callbackUrl=ORIGIN+'/callback';

const githubErrors=new Set(['incorrect_client_credentials','redirect_uri_mismatch','bad_verification_code','unverified_user_email','invalid_grant','invalid_client','invalid_request','invalid_code_verifier','code_verifier_mismatch','access_denied','temporarily_unavailable']);
class GitHubIdentityError extends Error {
 constructor(stage,reason){super('GitHub identity verification failed');this.stage=stage;this.reason=reason;}
}
const credential=v=>typeof v==='string'?v.trim():'';
async function githubRequest(fetcher,url,init,stage){
 let r;try{r=await fetcher(url,init);}catch(err){
  const reason=err?.name==='TimeoutError'||err?.name==='AbortError'?'request_timeout':err?.name==='TypeError'?'fetch_type_error':'network_error';
  throw new GitHubIdentityError(stage,reason);
 }
 // Never follow redirects: the request carries credentials. Manual mode works on the pinned Workers compatibility date.
 if(r.status>=300&&r.status<400)throw new GitHubIdentityError(stage,'unexpected_redirect');
 // GitHub's OAuth endpoint can return an OAuth error with HTTP 200.
 let body;try{body=await r.json();}catch{throw new GitHubIdentityError(stage,r.ok?'invalid_json':'http_'+r.status);}
 if(githubErrors.has(body?.error))throw new GitHubIdentityError(stage,body.error);
 if(!r.ok)throw new GitHubIdentityError(stage,'http_'+r.status);
 if(body?.error)throw new GitHubIdentityError(stage,'unknown_oauth_error');
 return body;
}
export async function upstreamIdentity(code,verifier,e,fetcher){
 const common={Accept:'application/json','User-Agent':'sports-radar-mcp'};
 const payload=await githubRequest(fetcher,'https://github.com/login/oauth/access_token',{
  method:'POST',headers:{...common,'Content-Type':'application/x-www-form-urlencoded'},
  body:new URLSearchParams({client_id:credential(e.SPORTS_GITHUB_CLIENT_ID),client_secret:credential(e.SPORTS_GITHUB_CLIENT_SECRET),code,redirect_uri:callbackUrl,code_verifier:verifier}).toString(),
  redirect:'manual',signal:AbortSignal.timeout(10000)
 },'github_token_exchange');
 if(typeof payload?.access_token!=='string'||!payload.access_token||/[\s\x00-\x1f\x7f]/.test(payload.access_token))throw new GitHubIdentityError('github_token_exchange','missing_or_invalid_access_token');
 const profile=await githubRequest(fetcher,'https://api.github.com/user',{
  headers:{Authorization:'Bearer '+payload.access_token,Accept:'application/vnd.github+json','User-Agent':'sports-radar-mcp','X-GitHub-Api-Version':'2022-11-28'},
  redirect:'manual',signal:AbortSignal.timeout(10000)
 },'github_profile');
 if(!validGithubIdentity(profile))throw new GitHubIdentityError('github_profile','invalid_identity');
 // Do not retain or forward the GitHub login token.
 return profile;
}
export async function githubAuthorizeUrl(state,verifier,e){
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier));
 const challenge=btoa(String.fromCharCode(...new Uint8Array(digest))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
 const url=new URL('https://github.com/login/oauth/authorize');
 url.search=new URLSearchParams({client_id:credential(e.SPORTS_GITHUB_CLIENT_ID),redirect_uri:callbackUrl,state,scope:'read:user',code_challenge:challenge,code_challenge_method:'S256'}).toString();
 return url.href;
}
const newVerifier=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
export async function authHandler(req,e,fetcher=fetch,errorRedirect){
 const url=new URL(req.url);
 if(url.origin!==ORIGIN)return response('Invalid service origin',404);
 if(!configured(e))return response('Service not configured or disabled',503);
 const oauth=e.OAUTH_PROVIDER;
 let stage='route';
 try{
  if(url.pathname==='/authorize'&&req.method==='GET'){
   stage='parse_authorization';
   const request=await oauth.parseAuthRequest(req);
   if(!allowedClient(request)||!allowedScopes(request))return response('Only the approved ChatGPT client and Sports Radar scopes are supported',403);
   stage='begin_consent';
   const details=await oauth.describeConsent(request),consent=await oauth.beginConsent(request);
   const scopes=grantedScopes(request);
   consent.headers.set('Content-Type','text/html; charset=utf-8');
   consent.headers.set('Referrer-Policy','no-referrer');
   consent.headers.set('Content-Security-Policy',"default-src 'none'; form-action 'self' https://github.com https://chatgpt.com; frame-ancestors 'none'; base-uri 'none'");
   return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sports Radar</title><h1>Connect Sports Radar</h1><p>Client: '+escapeHtml(details.clientName)+' ('+escapeHtml(details.clientDomain||'chatgpt.com')+')</p><p>Access is returned to '+escapeHtml(details.redirectHost)+'.</p><p>Permissions: '+escapeHtml(scopes.join(', '))+'. '+(freeConfigured(e)?'Sign in with your own GitHub account for free basic sports research. Owner-only services remain restricted.':'Only the repository owner may sign in while free access is disabled.')+' No repository or account permissions.</p><form action="/authorize" method="post"><input type="hidden" name="handle" value="'+escapeHtml(consent.handle)+'"><button name="decision" value="approve">Continue with GitHub</button> <button name="decision" value="deny">Deny</button></form>',{headers:consent.headers});
  }
  if(url.pathname==='/authorize'&&req.method==='POST'){
   if(!(req.headers.get('Content-Type')||'').startsWith('application/x-www-form-urlencoded'))return response('Invalid form',415);
   if((req.headers.get('Content-Length')&&Number(req.headers.get('Content-Length'))>8192))return response('Form too large',413);
   stage='read_consent_form';
   const form=await req.formData(),handle=form.get('handle');
   if(typeof handle!=='string'||handle.length>512)return response('Invalid consent handle');
   if(form.get('decision')!=='approve'){stage='deny_consent';const denied=await oauth.denyConsent(req,handle);return new Response(null,{status:303,headers:denied.headers});}
   stage='approve_consent';
   const approved=await oauth.approveConsent(req,handle);
   if(!allowedClient(approved.request)||!allowedScopes(approved.request))return response('Invalid client or scopes',403);
   const verifier=newVerifier();
   stage='begin_upstream';
   const upstream=await oauth.beginUpstream(approved.request,{data:{verifier},headers:approved.headers});
   stage='github_redirect';
   const result=redirect(await githubAuthorizeUrl(upstream.state,verifier,e),upstream.headers,303);
   console.log(JSON.stringify({service:'sports-radar',event:'oauth_github_redirect',status:303}));
   return result;
  }
  if(url.pathname==='/callback'&&req.method==='GET'){
   stage='finish_upstream';
   const {request,data,headers}=await oauth.finishUpstream(req);
   if(!allowedClient(request)||!allowedScopes(request))return response('Invalid client or scopes',403);
   const deny=()=>redirect(errorRedirect(request,'access_denied'),headers);
   const code=url.searchParams.get('code');
   if(url.searchParams.has('error')||!code||typeof data?.verifier!=='string')return deny();
   stage='github_identity';
   const user=await upstreamIdentity(code,data.verifier,e,fetcher);
   const privileged=owner(user);
   if(!privileged&&(!freeConfigured(e)||!validFreeId(String(user.id))))return deny();
   stage='complete_authorization';
   // Preserve existing owner grants exactly. Never issue owner properties to
   // any guest; bind every free grant to its own verified numeric GitHub ID.
   const grant=await oauth.completeAuthorization({
    request,userId:String(user.id),metadata:{},scope:grantedScopes(request),
    props:privileged?{ownerId:OWNER_ID}:{freeUserId:String(user.id)}
   });
   return redirect(grant.redirectTo,headers);
  }
  return response('Not found',404);
 }catch(error){
  // Only fixed, allowlisted provider diagnostics; never log messages, URLs, headers, cookies, tokens or codes.
  if(error instanceof GitHubIdentityError){
   console.warn(JSON.stringify({service:'sports-radar',event:'oauth_failure',stage:error.stage,reason:error.reason}));
   return response('Authorization could not be completed ('+error.stage+': '+error.reason+'). Restart the connection from ChatGPT.',400);
  }
  const kind=error?.name==='AuthorizationError'?'authorization_rejected':error?.name==='TypeError'?'runtime_type_error':'other_failure';
  console.warn(JSON.stringify({service:'sports-radar',event:'oauth_failure',stage,kind}));
  return response('Authorization could not be completed ('+stage+'). Restart the connection from ChatGPT.',400);
 }
}
export async function apiHandler(req,e,ctx){
 if(!configured(e))return response('Service not configured or disabled',503);
 const url=new URL(req.url);
 if(url.origin!==ORIGIN||url.pathname!=='/mcp')return response('Not found',404);
 if(ctx?.auth?.clientId!==CLIENT_ID||ctx?.auth?.audience!==RESOURCE||
    !Array.isArray(ctx?.auth?.scope)||ctx.auth.scope.length!==1||ctx.auth.scope[0]!==READ)return response('Forbidden',403);
 // Trust only the SDK-validated grant context, never caller-supplied headers.
 const props=ctx.props;
 const userId=ctx.auth.userId;
 if(props?.ownerId===OWNER_ID&&userId===String(OWNER_ID)&&!Object.hasOwn(props,'freeUserId'))
  return handleMcp(req,fetch,e,true);
 if(!freeConfigured(e)||!validFreeId(userId)||props?.freeUserId!==userId||Object.hasOwn(props,'ownerId'))
  return response('Forbidden',403);
 // Approximate per-location abuse controls; neither limiter grants privileges.
 // Check the user quota first so a throttled user cannot consume the service quota.
 try{
  if((await e.SPORTS_FREE_USER_LIMIT.limit({key:'github:'+userId}))?.success!==true||
     (await e.SPORTS_FREE_SERVICE_LIMIT.limit({key:'sports-free'}))?.success!==true)
   return response('Free Sports Radar rate limit reached. Retry in 60 seconds.',429,{'Retry-After':'60'});
 }catch{
  console.warn(JSON.stringify({service:'sports-radar',event:'free_rate_limit_unavailable'}));
  return response('Free access temporarily unavailable. Retry shortly.',503,{'Retry-After':'60'});
 }
 return handleMcp(req,fetch,e,'free');
}
export function createGateway(provider){return {fetch(req,e,ctx){
 const u=new URL(req.url);
 if(u.origin!==ORIGIN)return response('Invalid service origin',404);
 if(!isSportsOAuthPath(u.pathname))return response('Not found',404);
 if(!configured(e))return response('Service not configured or disabled',503);
 return provider.fetch(req,e,ctx);
}};}

