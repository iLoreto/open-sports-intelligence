// Fixed, operator-enabled confidential OAuth client (RFC 6749 §4.4).
// The pinned OAuth SDK handles human authorization-code grants separately.
// No GitHub identity is minted; this credential can only authorize diagnostics.
import { readLimited } from '../../sports-mcp-core/espn-service.ts';

const ORIGIN='https://open-sports-intelligence.iloreto97.workers.dev';
const RESOURCE=ORIGIN+'/mcp';
export const DEVOPS_TOKEN_PATH='/oauth/devops/token';
export const DEVOPS_SCOPE='sports:diagnostics';
export const DEVOPS_CLIENT='iloreto-devops';
const TTL=300;
const PREFIX='srd1';
const encoder=new TextEncoder();
const secret=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const hex=bytes=>Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
const bytes=s=>Uint8Array.from(s.match(/../g),v=>parseInt(v,16));
const key=raw=>crypto.subtle.importKey('raw',raw,{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
const sign=(k,s)=>crypto.subtle.sign('HMAC',k,encoder.encode(s));
const verify=(k,s,sig)=>crypto.subtle.verify('HMAC',k,sig,encoder.encode(s));
const configured=e=>e.SPORTS_DEVOPS_DIAGNOSTICS_ACCESS==='enabled'&&secret(e.SPORTS_RADAR_DEVOPS_CLIENT_SECRET)&&
 secret(e.SPORTS_RADAR_DEVOPS_SIGNING_SECRET)&&e.SPORTS_RADAR_DEVOPS_CLIENT_SECRET!==e.SPORTS_RADAR_DEVOPS_SIGNING_SECRET;
const header={'Cache-Control':'no-store',Pragma:'no-cache','X-Content-Type-Options':'nosniff'};
const json=(body,status=200,extra={})=>Response.json(body,{status,headers:{...header,...extra}});
const denied=()=>json({error:'invalid_client'},401,{'WWW-Authenticate':'Basic realm="sports-devops"'});
const limitFailure=status=>json({error:status===429?'temporarily_unavailable':'server_error'},status,{'Retry-After':'60'});
async function limited(e,limiterKey){
 try{
  const result=await e.SPORTS_CLIENT_RATE_LIMIT?.limit({key:limiterKey});
  return result?.success===true?null:limitFailure(result?.success===false?429:503);
 }catch{return limitFailure(503);}
}
const fixedContext=ORIGIN+'\n'+RESOURCE+'\n'+DEVOPS_CLIENT+'\n'+DEVOPS_SCOPE+'\n';
const tokenMessage=unsigned=>'sports-devops-access-v1\n'+fixedContext+unsigned;
// Domain-separated derived key: rotation of EITHER operator secret invalidates
// every old token on versions using the replacement configuration.
async function tokenKey(e,root){
 return key(await sign(root,'sports-devops-token-key-v1\n'+e.SPORTS_RADAR_DEVOPS_CLIENT_SECRET));
}
function suppliedSecret(request){
 const match=(request.headers.get('Authorization')??'').match(/^Basic ([A-Za-z0-9+/]{1,160}={0,2})$/i);
 if(!match)return null;
 try{
  const value=atob(match[1]),prefix=DEVOPS_CLIENT+':';
  return value.startsWith(prefix)&&secret(value.slice(prefix.length))?value.slice(prefix.length):null;
 }catch{return null;}
}
export function isDevopsBearer(request){
 return /^Bearer srd1\./i.test(request.headers.get('Authorization')??'');
}
export function devopsBearerDenied(){
 return json({error:'invalid_token'},401,{'WWW-Authenticate':'Bearer error="invalid_token", scope="'+DEVOPS_SCOPE+'"'});
}
export async function issueDevopsToken(request,e,now=Math.floor(Date.now()/1000)){
 const url=new URL(request.url);
 if(url.href!==ORIGIN+DEVOPS_TOKEN_PATH)return json({error:'invalid_request'},404);
 if(!configured(e))return json({error:'temporarily_unavailable'},503);
 if(request.method!=='POST')return json({error:'invalid_request'},405,{Allow:'POST'});
 // This first-party flow never runs in the browser, accepts no browser origin,
 // and uses a bounded Basic-auth request, not a login cookie or URL credential.
 if(request.headers.has('Origin'))return json({error:'invalid_request'},403);
 if(!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(request.headers.get('Content-Type')??''))return json({error:'invalid_request'},415);
 const ip=request.headers.get('CF-Connecting-IP')??'';
 const ipHash=hex(await crypto.subtle.digest('SHA-256',encoder.encode(/^[0-9a-fA-F:.]{1,45}$/.test(ip)?ip:'unknown')));
 const limit=await limited(e,'devops-token-ip:'+ipHash);if(limit)return limit;
 const supplied=suppliedSecret(request);if(!supplied)return denied();
 const root=await key(bytes(e.SPORTS_RADAR_DEVOPS_SIGNING_SECRET));
 // Compare the supplied credential through WebCrypto's HMAC verification.
 const expected=await sign(root,'client-auth-v1\n'+e.SPORTS_RADAR_DEVOPS_CLIENT_SECRET);
 if(!await verify(root,'client-auth-v1\n'+supplied,expected))return denied();
 const clientLimit=await limited(e,'devops-token-client:'+DEVOPS_CLIENT);if(clientLimit)return clientLimit;
 let form;
 try{form=new URLSearchParams(await readLimited(request.body,2048));}catch{return json({error:'invalid_request'},400);}
 const fields=['grant_type','scope','resource'];
 if([...form.keys()].length!==3||fields.some(name=>form.getAll(name).length!==1))return json({error:'invalid_request'},400);
 if(form.get('grant_type')!=='client_credentials')return json({error:'unsupported_grant_type'},400);
 if(form.get('scope')!==DEVOPS_SCOPE)return json({error:'invalid_scope'},400);
 if(form.get('resource')!==RESOURCE)return json({error:'invalid_target'},400);
 const unsigned=[PREFIX,now,now+TTL,hex(crypto.getRandomValues(new Uint8Array(16)))].join('.');
 const signature=hex(await sign(await tokenKey(e,root),tokenMessage(unsigned)));
 // No refresh token or persisted access token. Each request gets a short-lived
 // bearer for the sole fixed audience and scope; never send the client secret.
 return json({access_token:unsigned+'.'+signature,token_type:'Bearer',expires_in:TTL,scope:DEVOPS_SCOPE});
}
export async function verifyDevopsToken(request,e,now=Math.floor(Date.now()/1000)){
 if(!configured(e)||new URL(request.url).href!==RESOURCE)return false;
 const match=(request.headers.get('Authorization')??'').match(/^Bearer (srd1\.(\d{10})\.(\d{10})\.[a-f0-9]{32})\.([a-f0-9]{64})$/);
 if(!match)return false;
 const issued=Number(match[2]),expires=Number(match[3]);
 if(issued>now||expires!==issued+TTL||expires<=now)return false;
 const root=await key(bytes(e.SPORTS_RADAR_DEVOPS_SIGNING_SECRET));
 return verify(await tokenKey(e,root),tokenMessage(match[1]),bytes(match[4]));
}
