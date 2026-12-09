import { OAuthProvider, authorizationErrorRedirect } from '@cloudflare/workers-oauth-provider';
import { handleAuthorized } from './index.mjs';

// Fixed deployment/identity. Never trust Host or callback query parameters for redirects.
export const ORIGIN='https://iloreto-devops-mcp.iloreto97.workers.dev';
export const RESOURCE=ORIGIN+'/mcp';
const OWNER_ID=6209829;
const OWNER_LOGIN='iLoreto';
const CLIENT_ID='https://chatgpt.com/oauth/client.json';
const CLIENT_REDIRECT='https://chatgpt.com/connector_platform_oauth_redirect';
const READ='devops:read',WRITE='devops:write';
const escapeHtml=s=>String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const response=(message,status=400)=>new Response(message,{status,headers:{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"}});
const configured=e=>e.DEVOPS_ACCESS==='enabled'&&e.GITHUB_CLIENT_ID&&e.GITHUB_CLIENT_SECRET&&e.GITHUB_READ_TOKEN&&e.OAUTH_KV;
export const owner=u=>u?.id===OWNER_ID&&typeof u.login==='string'&&u.login.toLowerCase()===OWNER_LOGIN.toLowerCase();
export const allowedClient=r=>r?.clientId===CLIENT_ID&&r.redirectUri===CLIENT_REDIRECT;
const allowedScopes=r=>Array.isArray(r?.scope)&&r.scope.every(s=>s===READ||s===WRITE);
const grantedScopes=r=>r.scope.includes(WRITE)?[READ,WRITE]:[READ];
const redirect=(url,headers)=>{headers.set('Location',url);headers.set('Cache-Control','no-store');return new Response(null,{status:302,headers});};
const callbackUrl=ORIGIN+'/callback';

async function upstreamIdentity(code,verifier,e,fetcher){
 const r=await fetcher('https://github.com/login/oauth/access_token',{method:'POST',headers:{Accept:'application/json','Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:e.GITHUB_CLIENT_ID,client_secret:e.GITHUB_CLIENT_SECRET,code,redirect_uri:callbackUrl,code_verifier:verifier}),redirect:'error',signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw Error('GitHub code exchange failed');
 const payload=await r.json();
 if(typeof payload.access_token!=='string'||payload.error)throw Error('GitHub authorization failed');
 const profile=await fetcher('https://api.github.com/user',{headers:{Authorization:'Bearer '+payload.access_token,Accept:'application/vnd.github+json','User-Agent':'iloreto-devops-mcp'},redirect:'error',signal:AbortSignal.timeout(10000)});
 if(!profile.ok)throw Error('GitHub identity lookup failed');
 // Do not store or use the upstream GitHub login token for repository operations.
 return profile.json();
}
export async function githubAuthorizeUrl(state,verifier,e){
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier));
 const challenge=btoa(String.fromCharCode(...new Uint8Array(digest))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
 const url=new URL('https://github.com/login/oauth/authorize');
 url.search=new URLSearchParams({client_id:e.GITHUB_CLIENT_ID,redirect_uri:callbackUrl,state,scope:'read:user',code_challenge:challenge,code_challenge_method:'S256'}).toString();
 return url.href;
}
const newVerifier=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
export async function authHandler(req,e,fetcher=fetch){
 const url=new URL(req.url);
 if(url.origin!==ORIGIN)return response('Invalid service origin',404);
 if(url.pathname==='/health'&&req.method==='GET')return Response.json({service:'iloreto-devops-mcp',configured:!!configured(e),writesEnabled:e.DEVOPS_WRITES==='enabled',metadataWritesEnabled:e.DEVOPS_METADATA_WRITES==='enabled'},{headers:{'Cache-Control':'no-store'}});
 if(!configured(e))return response('Service not configured or disabled',503);
 const oauth=e.OAUTH_PROVIDER;
 try{
  if(url.pathname==='/authorize'&&req.method==='GET'){
   const request=await oauth.parseAuthRequest(req);
   if(!allowedClient(request)||!allowedScopes(request))return response('Only the approved ChatGPT client and DevOps scopes are supported',403);
   const details=await oauth.describeConsent(request),consent=await oauth.beginConsent(request);
   const scopes=grantedScopes(request);
   consent.headers.set('Content-Type','text/html; charset=utf-8');
   consent.headers.set('Referrer-Policy','no-referrer');
   consent.headers.set('Content-Security-Policy',"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
   return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>iLoreto DevOps</title><h1>Connect iLoreto DevOps</h1><p>Client: '+escapeHtml(details.clientName)+' ('+escapeHtml(details.clientDomain||'chatgpt.com')+')</p><p>Access is returned to '+escapeHtml(details.redirectHost)+'.</p><p>Permissions: '+escapeHtml(scopes.join(', '))+'. Only the repository owner may sign in. Administrative operations remain separately gated.</p><form action="/authorize" method="post"><input type="hidden" name="handle" value="'+escapeHtml(consent.handle)+'"><button name="decision" value="approve">Continue with GitHub</button> <button name="decision" value="deny">Deny</button></form>',{headers:consent.headers});
  }
  if(url.pathname==='/authorize'&&req.method==='POST'){
   if(!(req.headers.get('Content-Type')||'').startsWith('application/x-www-form-urlencoded'))return response('Invalid form',415);
   if((req.headers.get('Content-Length')&&Number(req.headers.get('Content-Length'))>8192))return response('Form too large',413);
   const form=await req.formData(),handle=form.get('handle');
   if(typeof handle!=='string'||handle.length>512)return response('Invalid consent handle');
   if(form.get('decision')!=='approve'){const denied=await oauth.denyConsent(req,handle);return new Response(null,{status:302,headers:denied.headers});}
   const approved=await oauth.approveConsent(req,handle);
   if(!allowedClient(approved.request)||!allowedScopes(approved.request))return response('Invalid client or scopes',403);
   const verifier=newVerifier();
   const upstream=await oauth.beginUpstream(approved.request,{data:{verifier},headers:approved.headers});
   return redirect(await githubAuthorizeUrl(upstream.state,verifier,e),upstream.headers);
  }
  if(url.pathname==='/callback'&&req.method==='GET'){
   const {request,data,headers}=await oauth.finishUpstream(req);
   if(!allowedClient(request)||!allowedScopes(request))return response('Invalid client or scopes',403);
   const deny=()=>redirect(authorizationErrorRedirect(request,'access_denied'),headers);
   const code=url.searchParams.get('code');
   if(url.searchParams.has('error')||!code||typeof data?.verifier!=='string')return deny();
   const user=await upstreamIdentity(code,data.verifier,e,fetcher);
   if(!owner(user))return deny();
   const grant=await oauth.completeAuthorization({request,userId:String(OWNER_ID),metadata:{},scope:grantedScopes(request),props:{ownerId:OWNER_ID}});
   return redirect(grant.redirectTo,headers);
  }
  return response('Not found',404);
 }catch{
  // OAuth helper failures may contain secrets or redirect data. Do not echo or log them.
  return response('Authorization could not be completed. Restart the connection from ChatGPT.',400);
 }
}
export async function apiHandler(req,e,ctx){
 if(!configured(e))return response('Service not configured or disabled',503);
 if(ctx?.props?.ownerId!==OWNER_ID||!Array.isArray(ctx?.auth?.scope))return response('Forbidden',403);
 return handleAuthorized(req,{...e,RESOURCE_URL:RESOURCE},new Set(ctx.auth.scope));
}
const provider=new OAuthProvider({
 apiRoute:'/mcp',
 apiHandler:{fetch:apiHandler},
 defaultHandler:{fetch(req,e){return authHandler(req,e);}},
 authorizeEndpoint:'/authorize',
 tokenEndpoint:'/oauth/token',
 scopesSupported:[READ,WRITE],
 resourceMetadata:{resource:RESOURCE,authorization_servers:[ORIGIN]},
 requiredScopes:[READ],
 clientIdMetadataDocumentEnabled:true
});
// Gate discovery and authorization as well as tool execution until configuration is complete.
export default {fetch(req,e,ctx){
 const u=new URL(req.url);
 if(u.origin!==ORIGIN)return response('Invalid service origin',404);
 if(u.pathname==='/health')return authHandler(req,e);
 if(!configured(e))return response('Service not configured or disabled',503);
 return provider.fetch(req,e,ctx);
}};
