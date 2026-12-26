import { recordRateLimit, traceId, type Provider } from './diagnostics.ts';

type Limiter = {limit(input:{key:string}):Promise<{success:boolean}>};
export interface RateLimitBindings {
  SPORTS_CLIENT_RATE_LIMIT?: Limiter;
  SPORTS_SERVICE_RATE_LIMIT?: Limiter;
  SPORTS_PROVIDER_RATE_LIMIT?: Limiter;
  SPORTS_HEAVY_RATE_LIMIT?: Limiter;
}
type Heavy = 'kalshi'|'novig'|'deep_dive'|'ufcstats_browser';
type Action = {provider:Provider;heavy?:Heavy};
type Failure = {status:429|503;body:{error:string;code:'RATE_LIMITED'|'RATE_LIMIT_UNAVAILABLE';retryAfterSeconds:60}};
const scanAction=(provider:unknown):Action|null=>provider==='kalshi'||provider==='novig'?{provider,heavy:provider}:null;

// Only existing provider-bound routes, not auth, discovery, health or static data.
export function webAction(request:Request):Action|null {
  const url=new URL(request.url),path=url.pathname;
  if(path==='/api/markets/scan'&&request.method==='POST')return scanAction(url.searchParams.get('provider')||'kalshi');
  if(request.method!=='GET')return null;
  if(path==='/api/nhl/xg-comparison')return {provider:'moneypuck'};
  if(path==='/api/games/deep-dive'||path==='/api/teams/deep-dive')return {provider:'espn',heavy:'deep_dive'};
  if(['/api/games/analyze','/api/nba/compare','/api/nations/scoreboard'].includes(path)||
     /^\/api\/leagues\/(nfl|nhl|mlb|wnba|ncaaf|ncaam|ncaav)\/(teams|compare)$/.test(path))return {provider:'espn'};
  return null;
}
// Only call after matching a known catalog tool and validating the OAuth grant.
export function toolAction(name:string,args:Record<string,unknown>):Action|null {
  if(name==='get_health')return null;
  if(name==='deep_dive_matchup'||name==='deep_dive_teams')return {provider:'espn',heavy:'deep_dive'};
  if(name==='scan_markets')return scanAction(args.provider);
  if(name.startsWith('moneypuck_'))return {provider:'moneypuck'};
  if(name==='get_ufcstats_fighter')return {provider:'ufcstats',heavy:'ufcstats_browser'};
  if(name==='get_ufcstats_snapshot')return {provider:'ufcstats'};
  return {provider:'espn'};
}

async function clientKey(request:Request,identity?:string):Promise<string> {
  // Do not accept identity from request arguments, cookies or arbitrary headers.
  // On the portal, use the Cloudflare edge IP, not X-Forwarded-For. A missing
  // address shares one bucket. Digest is pseudonymous, not anonymous.
  const ip=request.headers.get('CF-Connecting-IP')||'';
  const value=identity===undefined?'web:'+(/^[0-9a-fA-F:.]{1,45}$/.test(ip)?ip:'unknown'):'github:'+identity;
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('sports-radar:'+value));
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}

export async function limitAction(request:Request,env:RateLimitBindings,action:Action,identity?:string):Promise<Failure|null> {
  const scopes:{scope:'client'|'provider'|'heavy'|'service';binding:Limiter|undefined;key:string}[]=[
    {scope:'client',binding:env.SPORTS_CLIENT_RATE_LIMIT,key:await clientKey(request,identity)},
    {scope:'provider',binding:env.SPORTS_PROVIDER_RATE_LIMIT,key:action.provider},
    ...(action.heavy?[{scope:'heavy' as const,binding:env.SPORTS_HEAVY_RATE_LIMIT,key:action.heavy}]:[]),
    {scope:'service',binding:env.SPORTS_SERVICE_RATE_LIMIT,key:'sports-radar'}
  ];
  for(const {scope,binding,key} of scopes){
    let status:429|503;
    try {
      const decision=await binding?.limit({key});
      if(decision?.success===true)continue;
      status=decision?.success===false?429:503;
    }catch{status=503;}
    recordRateLimit(traceId(request),action.provider,scope,status===429?'throttled':'unavailable');
    return {status,body:{error:status===429?'Sports Radar is temporarily busy. Retry in 60 seconds.':'Sports Radar request protection temporarily unavailable. Retry in 60 seconds.',
      code:status===429?'RATE_LIMITED':'RATE_LIMIT_UNAVAILABLE',retryAfterSeconds:60}};
  }
  return null;
}
export function limitResponse(failure:Failure):Response {
  return Response.json(failure.body,{status:failure.status,headers:{'Cache-Control':'no-store','Retry-After':String(failure.body.retryAfterSeconds)}});
}
