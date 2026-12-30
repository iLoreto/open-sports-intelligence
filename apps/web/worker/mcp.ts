import { getDeepDive, getTeamDeepDive } from './deep-dive.ts';
import { espnDeepDiveSports, analysisFailure, type EspnDeepDiveSport } from './matchup-analysis.ts';
import { analyzeMatchup, matchupLeagues } from './analysis-contract.ts';
import { getUfcStatsFighter, type UFCStatsAutoEnv } from '../../sports-mcp-core/ufcstats-auto.ts';
import { readUfcStatsSnapshot, initializeUfcStatsSchema, ufcStatsSchemaStatus, type UFCStatsStorage } from '../../sports-mcp-core/ufcstats-service.ts';
import { tools as moneyPuckTools } from '../../moneypuck-mcp/index.ts';
// Stateless Streamable HTTP MCP adapter (2025-11-25 and compatible legacy versions).
// Authenticated read-only sports data. Never proxy caller-supplied URLs, credentials or headers.
import { espnLeagues as leagues, readEspn, readLimited } from '../../sports-mcp-core/espn-service.ts';
import { scanMarketQuotes, scanLeagues } from './market-scan.ts';
import { traceId, recordRpc, recordProvider, createAnalysisPayloadProbe } from './diagnostics.ts';
import { toolAction, limitAction, type RateLimitBindings } from './rate-limit.ts';
import { readMoneyPuckRpc, type MoneyPuckService } from './moneypuck.ts';
const league = { type: 'string', enum: Object.keys(leagues), description: 'ESPN league identifier' };
const date = { type: 'string', pattern: '^[0-9]{8}$', description: 'Schedule date YYYYMMDD (league-local date)' };
const id = { type: 'string', pattern: '^[0-9]{1,12}$', description: 'ESPN numeric identifier' };
function tool(name: string, description: string, properties: Record<string, unknown>, required: string[]) {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } };
}
const deepDiveTool=tool('deep_dive_matchup','Portal deep dive for an ESPN event. Available in free preview mode only. Historical directional assessment, not calibrated probability.',{league:{type:'string',enum:Object.keys(espnDeepDiveSports)},eventId:id},['league','eventId']);
const teamDeepDiveTool=tool('deep_dive_teams','Historical team comparison without a scheduled event. Use ESPN numeric team IDs, not portal NBA IDs. Free preview only; no calibrated probabilities.',{league:{type:'string',enum:Object.keys(espnDeepDiveSports)},leftTeamId:id,rightTeamId:id,sample:{type:'integer',enum:[5,10,20]}},['league','leftTeamId','rightTeamId','sample']);
const deepDiveTools=[deepDiveTool,teamDeepDiveTool];
// Only these read-only provider calls are in the operator-authorized service grant.
const diagnosticsTools=new Set(['get_scoreboard','analyze_matchup','deep_dive_matchup','deep_dive_teams']);
const tools = [
  tool('analyze_matchup', 'Same ESPN matchup analysis as the portal: recent form, head-to-head, standings and available injuries. No calibrated probabilities or confirmed lineups. Report retrieval time and partial history.', { league: {type:'string',enum:matchupLeagues}, eventId:id }, ['league','eventId']),
  tool('get_scoreboard', 'Fetch ESPN scores and event status for one league/date. ATP/WTA may omit Challenger and ITF events.', { league, date }, ['league', 'date']),
  tool('get_schedule', 'Fetch ESPN fixtures for a specific league/date, including scheduled and completed events.', { league, date }, ['league', 'date']),
  tool('get_game_stats', 'Fetch ESPN event summary and available statistics. For UFC, supply the league-local date and card or fight ID from get_scoreboard; returns scoreboard metadata only, not detailed fight statistics.', { league, eventId: id, date: { ...date, description: 'Required for UFC card/fight lookup; omit for other leagues' } }, ['league', 'eventId']),
  tool('get_ufc_fighter_profile', 'Current ESPN UFC athlete profile using the athlete ID from a scoreboard; returns physical attributes and provider display units when available, not official weigh-ins or historical statistics.', { league: { type: 'string', enum: ['ufc'] }, athleteId: id }, ['league','athleteId']),
  tool('get_ufc_fighter_history', 'Retrieve completed UFC bouts and recent five/ten observed samples for an ESPN athlete ID. Omit dates to discover up to ten recent event dates automatically; or supply 1–10 explicit scoreboard dates. Partial history, no forecasts. Exclusive UTC cutoff midnight YYYYMMDD.', { league: { type: 'string', enum: ['ufc'] }, athleteId: id, dates: { type: 'array', items: date, minItems: 1, maxItems: 10, uniqueItems: true, description: 'Optional explicit scoreboard dates; omit to discover recent UFC event dates' }, cutoff: { ...date, description: 'Exclusive UTC cutoff YYYYMMDD (midnight UTC); cannot be future' } }, ['league','athleteId','cutoff']),
  {...tool('get_ufcstats_fighter', 'Look up a UFCStats fighter by exact full name; automatically retrieve and privately cache a missing or stale profile through the bound browser. No ESPN fallback. Career metrics only; may fail if source or browser quota unavailable.', {fullName:{type:'string',description:'Exact full fighter name'}}, ['fullName']), annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:true}},
  tool('get_ufcstats_snapshot', 'Read an operator-imported UFCStats fighter or fight capture by canonical 16-hex provider ID and exclusive UTC capture cutoff. Offline snapshot, not live, not complete history. No ESPN fallback.', { kind: { type: 'string', enum: ['fighter','fight'] }, providerId: { type: 'string', pattern: '^[a-f0-9]{16}$' }, cutoff: { type: 'string', description: 'Exclusive UTC timestamp YYYY-MM-DDTHH:mm:ss.sssZ, not future' } }, ['kind','providerId','cutoff']),
  tool('get_injuries', 'Fetch available ESPN league injuries; not a guarantee of complete injury coverage.', { league }, ['league']),
  tool('get_standings', 'Fetch available ESPN league standings.', { league }, ['league']),
  tool('get_team_stats', 'Fetch ESPN team detail and available statistics using a numeric team ID.', { league, teamId: id }, ['league', 'teamId']),
  tool('scan_markets', 'Manually scan read-only market quotes for the same supported leagues and 12-hour/live horizon as the web scanner, including regulation-time EPL, La Liga, Serie A and Champions League winner/draw contracts. Kalshi supported; Novig NBA and NFL full-game winner quotes only (other leagues unavailable); NFL final ties settle at 0.500 per outcome. Novig asks exclude fees and are derived from opposing bids. Prices are provider quotes, not independent probabilities. Returns source, scan time, cache age and partial coverage.', { provider: { type: 'string', enum: ['kalshi', 'novig'] }, league: { type: 'string', enum: [...scanLeagues] }, min: { type: 'integer', minimum: 1, maximum: 99 }, max: { type: 'integer', minimum: 1, maximum: 99 } }, ['provider', 'league', 'min', 'max']),
  tool('get_health', 'Describe the MCP service and supported leagues. Does not probe upstream availability.', {}, [])
];
// Every MCP request requires a validated OAuth sports grant. MoneyPuck also
// requires the configured private service binding and explicit enable flag.
export type MoneyPuckGateway = UFCStatsAutoEnv & RateLimitBindings & {
 DEEP_DIVE_ACCESS?: string;
 ANALYSIS_PAYLOAD_DIAGNOSTICS?: string;
 MONEYPUCK_MCP?: MoneyPuckService;
 MONEYPUCK_GATEWAY_ACCESS?: string;
};
const privateTools=moneyPuckTools.map(t=>({...t,name:'moneypuck_'+t.name,
 description:t.description+' Source: MoneyPuck.com; cached season data only, not live.'}));
function authorized(env:MoneyPuckGateway,sportsAuthorized:boolean):boolean{
 return sportsAuthorized===true&&env.MONEYPUCK_GATEWAY_ACCESS==='enabled'&&!!env.MONEYPUCK_MCP;
}
async function callMoneyPuck(name:string,args:Record<string,unknown>,env:MoneyPuckGateway,correlationId:string|null){
 const definition=privateTools.find(t=>t.name===name);
 if(!definition||!env.MONEYPUCK_MCP)return result({error:'MoneyPuck unavailable'},true);
 if(Object.keys(args).some(k=>!Object.hasOwn(definition.inputSchema.properties,k))||
    definition.inputSchema.required.some(k=>!Object.hasOwn(args,k)))return result({error:'Invalid tool arguments'},true);
 const started=Date.now();
 try{
  const {payload,bytes}=await readMoneyPuckRpc(env.MONEYPUCK_MCP,name.slice('moneypuck_'.length),args);
  recordProvider(correlationId,'moneypuck','moneypuck_rpc',payload.isError?'service_or_provider_error':'ok',started,{payloadBytes:bytes});
  return payload;
 }catch{
  recordProvider(correlationId,'moneypuck','moneypuck_rpc','service_error',started);
  return result({error:'MoneyPuck internal service unavailable or invalid response'},true);
 }
}
const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
function rpcErrorResponse(id: unknown, code: number, message: string, status = 200) {
  return Response.json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }, { status, headers });
}
function rpcResultResponse(id: unknown, result: unknown) {
  return Response.json({ jsonrpc: '2.0', id, result }, { headers });
}
function result(value: unknown, isError = false) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], isError };
}
async function call(name: string, args: Record<string, unknown>, fetcher: typeof fetch, env: MoneyPuckGateway,correlationId:string|null) {
  const definition = [...tools,...(env.DEEP_DIVE_ACCESS==='free'?deepDiveTools:[])].find(t=>t.name===name);
  if (!definition) throw new Error('Unknown tool');
  const schema = definition.inputSchema;
  if (Object.keys(args).some(k => !Object.hasOwn(schema.properties, k)) || schema.required.some(k => !Object.hasOwn(args, k)))
    return result({ error: 'Invalid tool arguments' }, true);
  if (deepDiveTools.some(t=>t.name===name)) {
    const compare=name===teamDeepDiveTool.name;
    const validId=(v:unknown):v is string=>typeof v==='string'&&/^[1-9][0-9]{0,11}$/.test(v);
    if(typeof args.league!=='string'||!Object.hasOwn(espnDeepDiveSports,args.league)||(compare?(!validId(args.leftTeamId)||!validId(args.rightTeamId)||args.leftTeamId===args.rightTeamId||typeof args.sample!=='number'||![5,10,20].includes(args.sample)):!validId(args.eventId)))return result({error:'Select a supported team sport and valid matchup'},true);
    const started=Date.now();
    try {
      const signal=AbortSignal.timeout(90_000);
      const probe=createAnalysisPayloadProbe(env.ANALYSIS_PAYLOAD_DIAGNOSTICS,correlationId);
      const report=compare?await getTeamDeepDive(args.league as EspnDeepDiveSport,args.leftTeamId as string,args.rightTeamId as string,args.sample as number,signal,fetcher,probe):await getDeepDive(args.league as EspnDeepDiveSport,args.eventId as string,signal,fetcher,probe);
      recordProvider(correlationId,'espn','deep_dive','ok',started,{snapshotAt:report.fetchedAt,modelVersion:report.modelVersion,partial:report.coverage==='partial',httpStatus:200});
      return result(report);
    } catch(error){
      const failure=analysisFailure(error,'Verified ESPN deep-dive data unavailable');
      recordProvider(correlationId,'espn','deep_dive',failure.errorCode?'provider_error':'service_or_provider_error',started,failure);
      return result(failure,true);
    }
  }
  if (name === 'analyze_matchup') {
    const response = await analyzeMatchup(args.league,args.eventId,AbortSignal.timeout(90_000),correlationId,fetcher,env.ANALYSIS_PAYLOAD_DIAGNOSTICS);
    return result(response.value,response.status !== 200);
  }
  if (name === 'scan_markets') {
    if (typeof args.provider !== 'string' || !['kalshi','novig'].includes(args.provider) ||
        typeof args.league !== 'string' || !(scanLeagues as readonly string[]).includes(args.league) ||
        typeof args.min !== 'number' || typeof args.max !== 'number' ||
        !Number.isInteger(args.min) || !Number.isInteger(args.max) || args.min < 1 || args.max > 99 || args.min > args.max) {
      return result({ error: 'Specify a supported provider, league and integer price range from 1 to 99 cents.' }, true);
    }
    const params = new URLSearchParams({ provider: args.provider, league: args.league, min: String(args.min), max: String(args.max) });
    const response = await scanMarketQuotes(params, AbortSignal.timeout(90_000), env.DB, fetcher,correlationId);
    const data = await response.json() as Record<string, unknown>;
    const retryAfter = response.headers.get('Retry-After');
    return result({ ...data, ...(retryAfter !== null ? { retryAfterSeconds: Number(retryAfter) } : {}) }, !response.ok);
  }
  if (name === 'get_ufcstats_fighter') {
    const started=Date.now();
    const response = await getUfcStatsFighter(args,env);
    const value=response.value as Record<string,unknown>;
    const data=isObject(value.data)?value.data:{};
    recordProvider(correlationId,'ufcstats','ufcstats_read',response.ok?'ok':'service_or_provider_error',started,
      {cache:value.cache,ageSeconds:value.ageSeconds,snapshotAt:data.capturedAt,normalizationVersion:data.normalizationVersion});
    return result(response.value,!response.ok);
  }
  if (name === 'get_ufcstats_snapshot') {
    const started=Date.now();
    const response = await readUfcStatsSnapshot(args, env);
    const value=response.value as Record<string,unknown>;
    const data=isObject(value.data)?value.data:{};
    recordProvider(correlationId,'ufcstats','ufcstats_read',response.ok?'ok':'service_or_provider_error',started,
      {ageSeconds:value.ageSeconds,snapshotAt:data.capturedAt,normalizationVersion:data.normalizationVersion});
    return result(response.value, !response.ok);
  }
  if (name === 'get_health') return result({ status: 'ok', transport: 'streamable-http', provider: 'ESPN public JSON', leagues: Object.keys(leagues), upstreamChecked: false, ufcstats: { schema: await ufcStatsSchemaStatus(env), accessEnabled: env.UFCSTATS_SNAPSHOT_ACCESS === 'enabled', live: false } });
  if (typeof args.league !== 'string' || !Object.hasOwn(leagues, args.league)) return result({ error: 'Unsupported league' }, true);
  const started=Date.now();
  const response = await readEspn(name, args, fetcher);
  const value=response.value as Record<string,unknown>;
  recordProvider(correlationId,'espn','espn_read',response.ok?'ok':value.errorCode?'provider_error':'service_or_provider_error',started,
    {errorCode:value.errorCode,httpStatus:value.httpStatus,snapshotAt:value.fetchedAt});
  return result(response.value, !response.ok);
}

export async function handleMcp(request: Request, fetcher: typeof fetch = fetch, env:MoneyPuckGateway={},sportsAuthorized=false,githubUserId?:string,diagnosticsClient=false): Promise<Response> {
  const correlationId=traceId(request);
  let rpcMethod:'initialize'|'ping'|'tools/list'|'tools/call'|'unknown'='unknown';
  let rpcTool:string|null=null;
  const rpcError=(id:unknown,code:number,message:string,status=200)=>{
    recordRpc(correlationId,rpcMethod,'rpc_error',code,rpcTool);
    return rpcErrorResponse(id,code,message,status);
  };
  const rpcResult=(id:unknown,value:unknown)=>{
    const body=rpcTool&&isObject(value)&&Array.isArray(value.content)&&isObject(value.content[0])&&typeof value.content[0].text==='string'
      ?value.content[0].text:null;
    recordRpc(correlationId,rpcMethod,isObject(value)&&value.isError===true?'tool_error':'ok',null,rpcTool,
      correlationId&&body!==null?new TextEncoder().encode(body).byteLength:null);
    return rpcResultResponse(id,value);
  };
  if(sportsAuthorized!==true||(diagnosticsClient?githubUserId!=='iloreto-devops':typeof githubUserId!=='string'||!/^[1-9][0-9]{0,15}$/.test(githubUserId)||!Number.isSafeInteger(Number(githubUserId))))return rpcError(null,-32600,'Authentication required',401);
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== new URL(request.url).origin) return rpcError(null, -32600, 'Forbidden origin', 403);
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { ...headers, Allow: 'POST' } });
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || ''))
    return rpcError(null, -32600, 'Expected application/json', 415);
  const version = request.headers.get('MCP-Protocol-Version');
  if (version && !versions.includes(version)) return rpcError(null, -32600, 'Unsupported protocol version', 400);
  let message: unknown;
  try { message = JSON.parse(await readLimited(request.body, 16 * 1024)); }
  catch { return rpcError(null, -32700, 'Invalid or oversized JSON', 400); }
  if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
      (Object.hasOwn(message, 'id') && typeof message.id !== 'string' && typeof message.id !== 'number'))
    return rpcError(null, -32600, 'Invalid JSON-RPC request', 400);
  const { id: requestId, method } = message;
  if(method==='initialize'||method==='ping'||method==='tools/list'||method==='tools/call')rpcMethod=method;
  // Stateless transport: notifications have no response body.
  if (!Object.hasOwn(message, 'id')) {
    recordRpc(correlationId,'notification','ok');
    return new Response(null, { status: 202, headers });
  }
  const params = message.params === undefined ? {} : message.params;
  if (!isObject(params)) return rpcError(requestId, -32602, 'Invalid parameters');
  if (method === 'initialize') {
    if (typeof params.protocolVersion !== 'string') return rpcError(requestId, -32602, 'Missing protocol version');
    // Owner-approved fixed internal storage bootstrap; no callable write tool.
    if(!diagnosticsClient)await initializeUfcStatsSchema(env);
    return rpcResult(requestId, { protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: { tools: {} }, serverInfo: { name: 'open-sports-intelligence', version: '0.1.0' },
      instructions: diagnosticsClient?'Read-only production scoreboard and analysis parity diagnostics.':authorized(env,sportsAuthorized)?'Read-only ESPN, cached MoneyPuck and manual market quote research. Credit MoneyPuck.com, report snapshot time and stale status. Historical lines are not confirmed lineups. Never infer missing live stats.':'Read-only ESPN sports research and manual market quotes. Report source and retrieval time; never infer missing scores or complete coverage.' });
  }
  if (method === 'ping') return rpcResult(requestId, {});
  if (method === 'tools/list') {
    const publicTools=env.DEEP_DIVE_ACCESS==='free'?[...tools,...deepDiveTools]:tools;
    const listed = diagnosticsClient?publicTools.filter(t=>diagnosticsTools.has(t.name)):authorized(env,sportsAuthorized)?[...publicTools,...privateTools]:publicTools;
    // OpenAI tool-level auth declaration matches the mandatory OAuth transport.
    // No anonymous scheme; no change to authorization or provider dispatch.
    return rpcResult(requestId, { tools: listed.map(definition=>({
      ...definition, _meta: { securitySchemes: [{type:'oauth2',scopes:[diagnosticsClient?'sports:diagnostics':'sports:read']}] }
    })) });
  }
  if (method === 'tools/call') {
    if(diagnosticsClient&&(typeof params.name!=='string'||!diagnosticsTools.has(params.name)))return rpcError(requestId,-32601,'Unknown tool or invalid arguments');
    const privateTool=typeof params.name==='string'&&privateTools.some(t=>t.name===params.name);
    if(privateTool&&!authorized(env,sportsAuthorized))return rpcError(requestId,-32601,'Unknown tool or invalid arguments');
    if(typeof params.name!=='string'||(!privateTool&&!tools.some(t=>t.name===params.name)&&!(deepDiveTools.some(t=>t.name===params.name)&&env.DEEP_DIVE_ACCESS==='free'))||
       (params.arguments!==undefined&&!isObject(params.arguments)))return rpcError(requestId,-32602,'Unknown tool or invalid arguments');
    rpcTool=params.name;
    const args=(params.arguments??{}) as Record<string,unknown>;
    const action=toolAction(params.name,args);
    if(action){
      const failure=await limitAction(request,env,action,githubUserId);
      if(failure){
        // A tool error is not an OAuth/transport failure. Keep the connection usable.
        const response=rpcResult(requestId,result(failure.body,true));
        response.headers.set('Retry-After',String(failure.body.retryAfterSeconds));
        return response;
      }
    }
    return rpcResult(requestId,privateTool?await callMoneyPuck(params.name,args,env,correlationId):
      await call(params.name,args,fetcher,env,correlationId));
  }
  return rpcError(requestId, -32601, 'Method not found');
}

