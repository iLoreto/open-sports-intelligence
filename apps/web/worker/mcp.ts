import { readUfcStatsSnapshot, type UFCStatsStorage } from '../../sports-mcp-core/ufcstats-service.ts';
import { tools as moneyPuckTools } from '../../moneypuck-mcp/index.ts';
// Stateless Streamable HTTP MCP adapter (2025-11-25 and compatible legacy versions).
// Authenticated read-only sports data. Never proxy caller-supplied URLs, credentials or headers.
import { espnLeagues as leagues, readEspn, readLimited } from '../../sports-mcp-core/espn-service.ts';
const league = { type: 'string', enum: Object.keys(leagues), description: 'ESPN league identifier' };
const date = { type: 'string', pattern: '^[0-9]{8}$', description: 'Schedule date YYYYMMDD (league-local date)' };
const id = { type: 'string', pattern: '^[0-9]{1,12}$', description: 'ESPN numeric identifier' };
function tool(name: string, description: string, properties: Record<string, unknown>, required: string[]) {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } };
}
const tools = [
  tool('get_scoreboard', 'Fetch ESPN scores and event status for one league/date. ATP/WTA may omit Challenger and ITF events.', { league, date }, ['league', 'date']),
  tool('get_schedule', 'Fetch ESPN fixtures for a specific league/date, including scheduled and completed events.', { league, date }, ['league', 'date']),
  tool('get_game_stats', 'Fetch ESPN event summary and available statistics. For UFC, supply the league-local date and card or fight ID from get_scoreboard; returns scoreboard metadata only, not detailed fight statistics.', { league, eventId: id, date: { ...date, description: 'Required for UFC card/fight lookup; omit for other leagues' } }, ['league', 'eventId']),
  tool('get_ufc_fighter_profile', 'Current ESPN UFC athlete profile using the athlete ID from a scoreboard; returns physical attributes and provider display units when available, not official weigh-ins or historical statistics.', { league: { type: 'string', enum: ['ufc'] }, athleteId: id }, ['league','athleteId']),
  tool('get_ufc_fighter_history', 'Retrieve completed UFC bouts and recent five/ten observed samples for an ESPN athlete ID. Omit dates to discover up to ten recent event dates automatically; or supply 1–10 explicit scoreboard dates. Partial history, no forecasts. Exclusive UTC cutoff midnight YYYYMMDD.', { league: { type: 'string', enum: ['ufc'] }, athleteId: id, dates: { type: 'array', items: date, minItems: 1, maxItems: 10, uniqueItems: true, description: 'Optional explicit scoreboard dates; omit to discover recent UFC event dates' }, cutoff: { ...date, description: 'Exclusive UTC cutoff YYYYMMDD (midnight UTC); cannot be future' } }, ['league','athleteId','cutoff']),
  tool('get_ufcstats_snapshot', 'Read an operator-imported UFCStats fighter or fight capture by canonical 16-hex provider ID and exclusive UTC capture cutoff. Offline snapshot, not live, not complete history. No ESPN fallback.', { kind: { type: 'string', enum: ['fighter','fight'] }, providerId: { type: 'string', pattern: '^[a-f0-9]{16}$' }, cutoff: { type: 'string', description: 'Exclusive UTC timestamp YYYY-MM-DDTHH:mm:ss.sssZ, not future' } }, ['kind','providerId','cutoff']),
  tool('get_injuries', 'Fetch available ESPN league injuries; not a guarantee of complete injury coverage.', { league }, ['league']),
  tool('get_standings', 'Fetch available ESPN league standings.', { league }, ['league']),
  tool('get_team_stats', 'Fetch ESPN team detail and available statistics using a numeric team ID.', { league, teamId: id }, ['league', 'teamId']),
  tool('get_health', 'Describe the MCP service and supported leagues. Does not probe upstream availability.', {}, [])
];
// Every MCP request requires a validated OAuth owner grant. MoneyPuck also
// requires the configured private service binding and explicit enable flag.
export type MoneyPuckGateway = UFCStatsStorage & {
 MONEYPUCK_MCP?: {callTool(name:string,args:Record<string,unknown>):Promise<string>};
 MONEYPUCK_GATEWAY_ACCESS?: string;
};
const privateTools=moneyPuckTools.map(t=>({...t,name:'moneypuck_'+t.name,
 description:t.description+' Source: MoneyPuck.com; cached season data only, not live.'}));
function authorized(env:MoneyPuckGateway,ownerAuthorized:boolean):boolean{
 return ownerAuthorized===true&&env.MONEYPUCK_GATEWAY_ACCESS==='enabled'&&!!env.MONEYPUCK_MCP;
}
async function callMoneyPuck(name:string,args:Record<string,unknown>,env:MoneyPuckGateway){
 const definition=privateTools.find(t=>t.name===name);
 if(!definition||!env.MONEYPUCK_MCP)return result({error:'MoneyPuck unavailable'},true);
 if(Object.keys(args).some(k=>!Object.hasOwn(definition.inputSchema.properties,k))||
    definition.inputSchema.required.some(k=>!Object.hasOwn(args,k)))return result({error:'Invalid tool arguments'},true);
 try{
  const raw=await env.MONEYPUCK_MCP.callTool(name.slice('moneypuck_'.length),args);
  if(typeof raw!=='string'||new TextEncoder().encode(raw).byteLength>512*1024)throw Error('Invalid response size');
  const payload:unknown=JSON.parse(raw);
  if(!isObject(payload)||typeof payload.isError!=='boolean'||!Array.isArray(payload.content)||
     payload.content.length!==1||!isObject(payload.content[0])||payload.content[0].type!=='text'||
     typeof payload.content[0].text!=='string')throw Error('Invalid response');
  return payload;
 }catch{return result({error:'MoneyPuck internal service unavailable or invalid response'},true);}
}
const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
function rpcError(id: unknown, code: number, message: string, status = 200) {
  return Response.json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }, { status, headers });
}
function rpcResult(id: unknown, result: unknown) {
  return Response.json({ jsonrpc: '2.0', id, result }, { headers });
}
function result(value: unknown, isError = false) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], isError };
}
async function call(name: string, args: Record<string, unknown>, fetcher: typeof fetch, env: MoneyPuckGateway) {
  const definition = tools.find(t => t.name === name);
  if (!definition) throw new Error('Unknown tool');
  const schema = definition.inputSchema;
  if (Object.keys(args).some(k => !Object.hasOwn(schema.properties, k)) || schema.required.some(k => !Object.hasOwn(args, k)))
    return result({ error: 'Invalid tool arguments' }, true);
  if (name === 'get_ufcstats_snapshot') {
    const response = await readUfcStatsSnapshot(args, env);
    return result(response.value, !response.ok);
  }
  if (name === 'get_health') return result({ status: 'ok', transport: 'streamable-http', provider: 'ESPN public JSON', leagues: Object.keys(leagues), upstreamChecked: false });
  if (typeof args.league !== 'string' || !Object.hasOwn(leagues, args.league)) return result({ error: 'Unsupported league' }, true);
  const response = await readEspn(name, args, fetcher);
  return result(response.value, !response.ok);
}

export async function handleMcp(request: Request, fetcher: typeof fetch = fetch, env:MoneyPuckGateway={},ownerAuthorized=false): Promise<Response> {
  if(ownerAuthorized!==true)return rpcError(null,-32600,'Authentication required',401);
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
  // Stateless transport: notifications have no response body.
  if (!Object.hasOwn(message, 'id')) return new Response(null, { status: 202, headers });
  const params = message.params === undefined ? {} : message.params;
  if (!isObject(params)) return rpcError(requestId, -32602, 'Invalid parameters');
  if (method === 'initialize') {
    if (typeof params.protocolVersion !== 'string') return rpcError(requestId, -32602, 'Missing protocol version');
    return rpcResult(requestId, { protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: { tools: {} }, serverInfo: { name: 'open-sports-intelligence', version: '0.1.0' },
      instructions: authorized(env,ownerAuthorized)?'Read-only ESPN and cached MoneyPuck sports research. Credit MoneyPuck.com, report snapshot time and stale status. Historical lines are not confirmed lineups. Never infer missing live stats.':'Read-only ESPN sports research. Report source and retrieval time; never infer missing scores or complete coverage.' });
  }
  if (method === 'ping') return rpcResult(requestId, {});
  if (method === 'tools/list') {
    const listed = authorized(env,ownerAuthorized)?[...tools,...privateTools]:tools;
    // OpenAI tool-level auth declaration matches the mandatory OAuth transport.
    // No anonymous scheme; no change to authorization or provider dispatch.
    return rpcResult(requestId, { tools: listed.map(definition=>({
      ...definition, _meta: { securitySchemes: [{type:'oauth2',scopes:['sports:read']}] }
    })) });
  }
  if (method === 'tools/call') {
    if(typeof params.name==='string'&&privateTools.some(t=>t.name===params.name)){
      if(!authorized(env,ownerAuthorized))return rpcError(requestId,-32601,'Unknown tool or invalid arguments');
      if(params.arguments!==undefined&&!isObject(params.arguments))return rpcError(requestId,-32602,'Invalid arguments');
      return rpcResult(requestId,await callMoneyPuck(params.name,(params.arguments??{}) as Record<string,unknown>,env));
    }
    if (typeof params.name !== 'string' || !tools.some(t => t.name === params.name) ||
        (params.arguments !== undefined && !isObject(params.arguments))) return rpcError(requestId, -32602, 'Unknown tool or invalid arguments');
    return rpcResult(requestId, await call(params.name, (params.arguments ?? {}) as Record<string, unknown>, fetcher, env));
  }
  return rpcError(requestId, -32601, 'Method not found');
}
 }, cutoff: { type: 'string', description: 'Exclusive UTC timestamp YYYY-MM-DDTHH:mm:ss.sssZ, not future' } }, ['kind','providerId','cutoff']),
  tool('get_injuries', 'Fetch available ESPN league injuries; not a guarantee of complete injury coverage.', { league }, ['league']),
  tool('get_standings', 'Fetch available ESPN league standings.', { league }, ['league']),
  tool('get_team_stats', 'Fetch ESPN team detail and available statistics using a numeric team ID.', { league, teamId: id }, ['league', 'teamId']),
  tool('get_health', 'Describe the MCP service and supported leagues. Does not probe upstream availability.', {}, [])
];
// Every MCP request requires a validated OAuth owner grant. MoneyPuck also
// requires the configured private service binding and explicit enable flag.
export type MoneyPuckGateway = UFCStatsStorage & {
 MONEYPUCK_MCP?: {callTool(name:string,args:Record<string,unknown>):Promise<string>};
 MONEYPUCK_GATEWAY_ACCESS?: string;
};
const privateTools=moneyPuckTools.map(t=>({...t,name:'moneypuck_'+t.name,
 description:t.description+' Source: MoneyPuck.com; cached season data only, not live.'}));
function authorized(env:MoneyPuckGateway,ownerAuthorized:boolean):boolean{
 return ownerAuthorized===true&&env.MONEYPUCK_GATEWAY_ACCESS==='enabled'&&!!env.MONEYPUCK_MCP;
}
async function callMoneyPuck(name:string,args:Record<string,unknown>,env:MoneyPuckGateway){
 const definition=privateTools.find(t=>t.name===name);
 if(!definition||!env.MONEYPUCK_MCP)return result({error:'MoneyPuck unavailable'},true);
 if(Object.keys(args).some(k=>!Object.hasOwn(definition.inputSchema.properties,k))||
    definition.inputSchema.required.some(k=>!Object.hasOwn(args,k)))return result({error:'Invalid tool arguments'},true);
 try{
  const raw=await env.MONEYPUCK_MCP.callTool(name.slice('moneypuck_'.length),args);
  if(typeof raw!=='string'||new TextEncoder().encode(raw).byteLength>512*1024)throw Error('Invalid response size');
  const payload:unknown=JSON.parse(raw);
  if(!isObject(payload)||typeof payload.isError!=='boolean'||!Array.isArray(payload.content)||
     payload.content.length!==1||!isObject(payload.content[0])||payload.content[0].type!=='text'||
     typeof payload.content[0].text!=='string')throw Error('Invalid response');
  return payload;
 }catch{return result({error:'MoneyPuck internal service unavailable or invalid response'},true);}
}
const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
function rpcError(id: unknown, code: number, message: string, status = 200) {
  return Response.json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }, { status, headers });
}
function rpcResult(id: unknown, result: unknown) {
  return Response.json({ jsonrpc: '2.0', id, result }, { headers });
}
function result(value: unknown, isError = false) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }], isError };
}
async function call(name: string, args: Record<string, unknown>, fetcher: typeof fetch) {
  const definition = tools.find(t => t.name === name);
  if (!definition) throw new Error('Unknown tool');
  const schema = definition.inputSchema;
  if (Object.keys(args).some(k => !Object.hasOwn(schema.properties, k)) || schema.required.some(k => !Object.hasOwn(args, k)))
    return result({ error: 'Invalid tool arguments' }, true);
  if (name === 'get_health') return result({ status: 'ok', transport: 'streamable-http', provider: 'ESPN public JSON', leagues: Object.keys(leagues), upstreamChecked: false });
  if (typeof args.league !== 'string' || !Object.hasOwn(leagues, args.league)) return result({ error: 'Unsupported league' }, true);
  const response = await readEspn(name, args, fetcher);
  return result(response.value, !response.ok);
}

export async function handleMcp(request: Request, fetcher: typeof fetch = fetch, env:MoneyPuckGateway={},ownerAuthorized=false): Promise<Response> {
  if(ownerAuthorized!==true)return rpcError(null,-32600,'Authentication required',401);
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
  // Stateless transport: notifications have no response body.
  if (!Object.hasOwn(message, 'id')) return new Response(null, { status: 202, headers });
  const params = message.params === undefined ? {} : message.params;
  if (!isObject(params)) return rpcError(requestId, -32602, 'Invalid parameters');
  if (method === 'initialize') {
    if (typeof params.protocolVersion !== 'string') return rpcError(requestId, -32602, 'Missing protocol version');
    return rpcResult(requestId, { protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: { tools: {} }, serverInfo: { name: 'open-sports-intelligence', version: '0.1.0' },
      instructions: authorized(env,ownerAuthorized)?'Read-only ESPN and cached MoneyPuck sports research. Credit MoneyPuck.com, report snapshot time and stale status. Historical lines are not confirmed lineups. Never infer missing live stats.':'Read-only ESPN sports research. Report source and retrieval time; never infer missing scores or complete coverage.' });
  }
  if (method === 'ping') return rpcResult(requestId, {});
  if (method === 'tools/list') {
    const listed = authorized(env,ownerAuthorized)?[...tools,...privateTools]:tools;
    // OpenAI tool-level auth declaration matches the mandatory OAuth transport.
    // No anonymous scheme; no change to authorization or provider dispatch.
    return rpcResult(requestId, { tools: listed.map(definition=>({
      ...definition, _meta: { securitySchemes: [{type:'oauth2',scopes:['sports:read']}] }
    })) });
  }
  if (method === 'tools/call') {
    if(typeof params.name==='string'&&privateTools.some(t=>t.name===params.name)){
      if(!authorized(env,ownerAuthorized))return rpcError(requestId,-32601,'Unknown tool or invalid arguments');
      if(params.arguments!==undefined&&!isObject(params.arguments))return rpcError(requestId,-32602,'Invalid arguments');
      return rpcResult(requestId,await callMoneyPuck(params.name,(params.arguments??{}) as Record<string,unknown>,env));
    }
    if (typeof params.name !== 'string' || !tools.some(t => t.name === params.name) ||
        (params.arguments !== undefined && !isObject(params.arguments))) return rpcError(requestId, -32602, 'Unknown tool or invalid arguments');
    return rpcResult(requestId, await call(params.name, (params.arguments ?? {}) as Record<string, unknown>, fetcher));
  }
  return rpcError(requestId, -32601, 'Method not found');
}
