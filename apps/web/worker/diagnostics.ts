import type { EspnPayloadObserver } from '../../sports-mcp-core/espn-service.ts';
// First-party request telemetry: never log URLs, headers, bodies, IDs from
// callers, GitHub identities, provider payloads, or exception messages.
export const REQUEST_ID_HEADER = 'X-Sports-Request-Id';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export type Provider = 'espn' | 'kalshi' | 'novig' | 'moneypuck' | 'ufcstats';
const apiRoutes = new Set([
  '/api/health','/api/nhl/xg-comparison','/api/tennis/status',
  '/api/games/deep-dive','/api/teams/deep-dive','/api/games/analyze',
  '/api/markets/scan','/api/nations/scoreboard','/api/nba/teams','/api/nba/compare','/api/nba/games'
]);
const oauthRoutes = new Set(['/authorize','/callback','/oauth/token','/oauth/devops/token',
  '/.well-known/oauth-authorization-server','/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/mcp']);
const httpMethods = new Set(['GET','POST','HEAD','OPTIONS','PUT','PATCH','DELETE']);
const providerNames = new Set(['espn','kalshi','novig','moneypuck','ufcstats']);
const espnCodes = new Set(['http','schema','timeout','network','invalid_json','oversize','missing_body','not_found','ambiguous']);
const normalizations = new Set(['ufcstats-browser-v1','ufcstats-offline-v1']);
const modelVersions = new Set(['historical-lean-v1']);

export function traceId(request: Request): string | null {
  const id=request.headers.get(REQUEST_ID_HEADER);
  return id && uuid.test(id) ? id : null;
}
function boundedNumber(value: unknown): number | null {
  return typeof value==='number' && Number.isSafeInteger(value) && value>=0 ? value : null;
}
function declaredBytes(headers: Headers): number | null {
  const value=headers.get('Content-Length');
  return value && /^\d{1,15}$/.test(value) ? boundedNumber(Number(value)) : null;
}
function snapshotTime(value: unknown): string | null {
  // Validate/canonicalize only an actual provider timestamp, never arbitrary text.
  return typeof value==='string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}
function emit(id: string | null, event: string, fields: Record<string, unknown>): void {
  if (!id || !uuid.test(id)) return;
  // All callers supply only explicitly selected metadata; never spread raw input.
  // Telemetry must not affect sports responses, even if logging fails.
  try { console.log({service:'sports-radar',event,requestId:id,...fields}); } catch {}
}
function classify(url: URL): {transport:'api'|'mcp'|'oauth'|'health';route:string;provider:Provider|null}|null {
  const path=url.pathname;
  if(path==='/health')return {transport:'health',route:'/health',provider:null};
  if(path==='/mcp'||path.startsWith('/mcp/'))return {transport:'mcp',route:path==='/mcp'?'/mcp':'/mcp/unknown',provider:null};
  if(oauthRoutes.has(path))return {transport:'oauth',route:path,provider:null};
  if(!path.startsWith('/api/'))return null;
  const leagueRoute=/^\/api\/leagues\/(nfl|nhl|mlb|wnba|ncaaf|ncaam|ncaav)\/(teams|compare)$/.exec(path);
  const route=apiRoutes.has(path)?path:leagueRoute?'/api/leagues/:league/'+leagueRoute[2]:'/api/unknown';
  const scanProvider=url.searchParams.get('provider')||'kalshi';
  const provider=path==='/api/markets/scan'?(scanProvider==='kalshi'||scanProvider==='novig'?scanProvider:null):
    path==='/api/nhl/xg-comparison'?'moneypuck':
    leagueRoute||['/api/games/analyze','/api/games/deep-dive','/api/teams/deep-dive','/api/nations/scoreboard','/api/nba/compare'].includes(path)?'espn':null;
  return {transport:'api',route,provider};
}
function httpOutcome(status:number, retryAfter:boolean) {
  if(status<400)return {layer:'none',code:null};
  if(status===401||status===403)return {layer:'authentication',code:status===401?'unauthenticated':'forbidden'};
  if(status===429||(status===503&&retryAfter))return {layer:'upstream_or_service',code:'rate_limited'};
  if(status===502||status===504)return {layer:'upstream_or_service',code:'upstream_failure'};
  if(status>=500)return {layer:'service',code:status===501?'not_supported':'service_unavailable'};
  return {layer:'transport',code:'request_rejected'};
}

/** One request ID at the edge, forwarded internally to the OAuth SDK/MCP handler.
 * Do not accept a caller-supplied correlation ID. Do not read or buffer bodies. */
export async function observeRequest(request:Request, dispatch:(request:Request)=>Promise<Response>):Promise<Response> {
  const route=classify(new URL(request.url));
  if(!route)return dispatch(request);
  const id=crypto.randomUUID(),started=Date.now();
  const headers=new Headers(request.headers);
  headers.set(REQUEST_ID_HEADER,id);
  const forwarded=new Request(request,{headers});
  const common={...route,method:httpMethods.has(request.method)?request.method:'OTHER',
    requestBytesDeclared:declaredBytes(request.headers)};
  let response:Response;
  try { response=await dispatch(forwarded); }
  catch {
    // Do not emit the exception or URL, and do not let telemetry change authentication.
    emit(id,'request',{...common,status:500,durationMs:Math.max(0,Date.now()-started),
      responseBytesDeclared:null,layer:'service',code:'unhandled_exception'});
    return Response.json({error:'Sports Radar temporarily unavailable'},{status:500,headers:{
      'Cache-Control':'no-store',[REQUEST_ID_HEADER]:id}});
  }
  emit(id,'request',{...common,status:response.status,durationMs:Math.max(0,Date.now()-started),
    responseBytesDeclared:declaredBytes(response.headers),...httpOutcome(response.status,response.headers.has('Retry-After'))});
  const responseHeaders=new Headers(response.headers);
  responseHeaders.set(REQUEST_ID_HEADER,id);
  // Preserve the status, cookies and streaming body (including redirect responses).
  return new Response(response.body,{status:response.status,statusText:response.statusText,headers:responseHeaders});
}

/** JSON-RPC errors and tool errors can have HTTP 200. Record their distinct layer. */
export function recordRpc(id:string|null, method:'initialize'|'ping'|'tools/list'|'tools/call'|'notification'|'unknown',
  outcome:'ok'|'rpc_error'|'tool_error', code:number|null=null, tool:string|null=null, payloadBytes:number|null=null):void {
  // Tool name must be an actual descriptor from the local catalog (call site).
  emit(id,'mcp_rpc',{transport:'mcp',method,tool,outcome,
    layer:outcome==='rpc_error'?'transport':outcome==='tool_error'?'service_or_provider':'none',
    rpcCode:outcome==='rpc_error'?code:null,toolPayloadBytes:boundedNumber(payloadBytes)});
}
export function recordProvider(id:string|null, provider:Provider, operation:'market_scan'|'espn_read'|'moneypuck_rpc'|'ufcstats_read'|'deep_dive',
  outcome:'ok'|'provider_error'|'service_error'|'invalid_arguments'|'rate_limited'|'service_or_provider_error',
  started:number, fields:{httpStatus?:unknown;errorCode?:unknown;cache?:unknown;ageSeconds?:unknown;snapshotAt?:unknown;normalizationVersion?:unknown;modelVersion?:unknown;partial?:unknown;payloadBytes?:unknown}={}):void {
  if(!providerNames.has(provider))return;
  const cache=fields.cache==='hit'||fields.cache==='miss'||fields.cache==='unavailable'?fields.cache:null;
  emit(id,'provider_result',{provider,operation,outcome,durationMs:Math.max(0,Date.now()-started),
    httpStatus:typeof fields.httpStatus==='number'&&fields.httpStatus>=100&&fields.httpStatus<=599?boundedNumber(fields.httpStatus):null,
    errorCode:typeof fields.errorCode==='string'&&espnCodes.has(fields.errorCode)?fields.errorCode:null,
    cache,ageSeconds:boundedNumber(fields.ageSeconds),snapshotAt:snapshotTime(fields.snapshotAt),
    normalizationVersion:typeof fields.normalizationVersion==='string'&&normalizations.has(fields.normalizationVersion)?fields.normalizationVersion:null,
    modelVersion:typeof fields.modelVersion==='string'&&modelVersions.has(fields.modelVersion)?fields.modelVersion:null,
    partial:typeof fields.partial==='boolean'?fields.partial:null,payloadBytes:boundedNumber(fields.payloadBytes)});
}

/** Never emit the limiter key or the underlying identity/network. */
export function recordRateLimit(id:string|null,provider:Provider,scope:'client'|'provider'|'heavy'|'service',
  outcome:'throttled'|'unavailable'):void {
  emit(id,'rate_limit',{provider,scope,outcome,retryAfterSeconds:60});
}

// Off by default; only an operator-set environment binding can enable this
// request-local probe. Route labels are constants, never raw paths or IDs.
export type AnalysisPayloadProbe = (url: string) => EspnPayloadObserver | undefined;
export function createAnalysisPayloadProbe(flag:string|undefined,id:string|null): AnalysisPayloadProbe|undefined {
  if(flag!=='enabled'||!id||!uuid.test(id))return undefined;
  let readIndex=0;
  return url => {
    const u=new URL(url);
    if(u.protocol!=='https:'||u.hostname!=='site.api.espn.com'||u.port||u.username||u.password)return undefined;
    const route=/^\/apis\/(?:site\/)?v2\/sports\/[a-z]+\/[a-z0-9.-]+\/(summary|standings|injuries|rankings|teams\/(?:[0-9]{1,12}|[a-z]{2,4})(?:\/schedule)?)$/.exec(u.pathname)?.[1];
    if(!route)return undefined;
    const operation=route.startsWith('teams/')?(route.endsWith('/schedule')?'schedule':'team_profile'):route;
    const index=++readIndex;
    return ({stage,payloadBytes,limitBytes,httpStatus}) => {
      emit(id,'analysis_payload',{provider:'espn',operation,readIndex:index,stage,
        payloadBytes:boundedNumber(payloadBytes),limitBytes:boundedNumber(limitBytes),httpStatus:boundedNumber(httpStatus)});
    };
  };
}
