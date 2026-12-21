import { readLimited } from '../../sports-mcp-core/espn-service.ts';

const host = 'https://api.novig.com';
const previewHost = /^[0-9a-f]{8}-open-sports-intelligence\.iloreto97\.workers\.dev$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function fields(v: unknown, names: string[]): Record<string, unknown> {
  if (!isObject(v)) return {};
  return Object.fromEntries(names.filter(k => Object.hasOwn(v,k) && (
    typeof v[k] === 'boolean' || (typeof v[k] === 'number' && Number.isFinite(v[k])) ||
    (typeof v[k] === 'string' && (v[k] as string).length <= 300) || v[k] === null
  )).map(k => [k,v[k]]));
}
function validPrice(v: unknown): v is string {
  return typeof v === 'string' && /^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(v);
}
const asPage = (v: unknown) => {
  if (!isObject(v) || !Array.isArray(v.items) || v.items.length > 20) throw new Error('Unexpected catalog page');
  return v;
};
const response = (body: unknown,status: number) => Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
/** Temporary preview-only manual verification route. Remove before this branch can merge.
 * No production endpoint, no account operations, no caller-selected provider paths or headers.
 */
export async function verifyNovigWorker(request: Request, fetcher: typeof fetch = fetch): Promise<Response> {
  const url = new URL(request.url);
  if (url.protocol !== 'https:' || !previewHost.test(url.hostname) || url.port) return response({error:'Not found'},404);
  if (request.method !== 'POST') return response({error:'Method not allowed'},405);
  if (url.search) return response({error:'No input accepted'},400);
  try { if ((await readLimited(request.body,1)).length) return response({error:'No input accepted'},400); }
  catch { return response({error:'No input accepted'},400); }
  const started = Date.now();
  const deadline = AbortSignal.any([request.signal,AbortSignal.timeout(55_000)]);
  const samples: Record<string,unknown>[] = [];
  const checks: Record<string,unknown>[] = [];
  async function get(path:string, params?:URLSearchParams) {
    const query = params ? '?' + params : '';
    const source = host + '/v3/public/' + path + query;
    let status: number | null = null;
    try {
      const r = await fetcher(source,{method:'GET',headers:{Accept:'application/json'},redirect:'manual',signal:AbortSignal.any([deadline,AbortSignal.timeout(12_000)])});
      status = r.status;
      if (!r.ok) { await r.body?.cancel(); throw new Error('HTTP '+status); }
      if (!/^application\/(?:json|[\w.+-]+\+json)(?:\s*;|$)/i.test(r.headers.get('Content-Type')??'')) {
        await r.body?.cancel(); throw new Error('Unexpected content type');
      }
      const value: unknown = JSON.parse(await readLimited(r.body,512*1024,'Novig sample exceeds 512 KiB'));
      checks.push({path,query,status,fetchedAt:new Date().toISOString()});
      return value;
    } catch(e) {
      const diagnostic = e instanceof Error ? e.message : '';
      const kind = status!==null ? 'http_or_schema' : /dns|resolve|ENOTFOUND/i.test(diagnostic) ? 'dns' :
        /tls|ssl|certificate/i.test(diagnostic) ? 'tls' : /timeout|aborted/i.test(diagnostic) ? 'timeout' :
        /redirect/i.test(diagnostic) ? 'redirect' : /network|connect|fetch failed/i.test(diagnostic) ? 'network' : 'unclassified';
      checks.push({path,query,status,fetchedAt:new Date().toISOString(),error:e instanceof Error?e.name:'UnknownError',kind});
      throw new Error('Novig '+path+' unavailable'+(status?' (HTTP '+status+')':''));
    }
  }
  // Independently compare the known previously-working catalog URL with types/leagues.
  // The diagnostic never retries a denied request or follows a redirect.
  try {
    const catalog = asPage(await get('catalog/markets',new URLSearchParams({limit:'5'})));
    samples.push({kind:'known_catalog_read',pageCount:(catalog.items as unknown[]).length,partialCoverage:catalog.next!=null});
  } catch { /* preserve the failed check in the evidence; continue the separate league endpoint */ }
  try {
    const leagueData = await get('types/leagues');
    // The contract specifies an array of canonical names (strings), not a
    // restricted uppercase identifier grammar. A title with spaces must not
    // invalidate an entire feed. Capture only bounded structural metadata.
    const leagueShape = Array.isArray(leagueData)
      ? {kind:'array',length:leagueData.length,stringCount:leagueData.filter(x=>typeof x==='string').length,
        validIdentifierCount:leagueData.filter(x=>typeof x==='string'&&/^[A-Z0-9_.-]{1,50}$/i.test(x)).length,
        itemTypes:[...new Set(leagueData.slice(0,20).map(x=>Array.isArray(x)?'array':x===null?'null':typeof x))]}
      : {kind:leagueData===null?'null':typeof leagueData,
        keys:isObject(leagueData)?Object.keys(leagueData).slice(0,15).map(k=>k.slice(0,60)):[]};
    samples.push({kind:'league_response_shape',shape:leagueShape});
    if (!Array.isArray(leagueData) || leagueData.length>5000 ||
        leagueData.some(x=>typeof x!=='string')) throw new Error('Unexpected league list');
    // Only known, safe target identifiers may become upstream query parameters.
    const leagues = (leagueData as string[]).filter(x=>/^[A-Z0-9_. -]{1,100}$/i.test(x)).slice(0,5000);
    // Read only provider-advertised identifiers. NBA is the first adapter target;
    // discover actual soccer league names from the returned list without guessing.
    const soccer = leagues.find(x=>/^(EPL|ENGLAND_PREMIER_LEAGUE|ENGLISH PREMIER LEAGUE|SOCCER_EPL|PREMIER_LEAGUE|PREMIER LEAGUE|ENG[._-]1)$/i.test(x));
    const targets = [...(leagues.includes('NBA')?['NBA']:[]),...(soccer?[soccer]:[])];
    if(!targets.includes('NBA')) throw new Error('NBA is not advertised by Novig');
    for (const league of targets) {
      const types = league==='NBA'?'MONEY':'MONEYLINE_3_WAY_WIN,MONEYLINE_3_WAY_DRAW';
      const params = new URLSearchParams({league,marketType:types,
        startsAfter:String(started-24*3600000),startsBefore:String(started+36*3600000),limit:'20'});
      const page = asPage(await get('catalog/markets',params));
      const marketItems = page.items as unknown[];
      const eligible = marketItems.filter(m=>isObject(m)&&typeof m.marketId==='string'&&uuid.test(m.marketId)&&
        typeof m.eventId==='string'&&uuid.test(m.eventId)&&typeof m.marketType==='string'&&types.split(',').includes(m.marketType)&&
        m.status==='OPEN'&&typeof m.startsTs==='number'&&Number.isSafeInteger(m.startsTs)&&
        m.startsTs > started-24*3600000 && m.startsTs < started+36*3600000 &&
        Array.isArray(m.outcomes)&&m.outcomes.length===2&&m.outcomes.every(o=>isObject(o)&&typeof o.outcomeId==='string'&&uuid.test(o.outcomeId)));
      // Prefer sample with actual bid data. Keep max two market samples per league.
      const ranked = eligible.sort((a,b)=>{
        const count=(m:unknown)=>(isObject(m)&&Array.isArray(m.outcomes)?m.outcomes.filter(o=>isObject(o)&&isObject(o.bid)&&validPrice(o.bid.price)).length:0);
        return count(b)-count(a);
      }).slice(0,2);
      const marketSamples = ranked.map(m=>{
        const market = m as Record<string,unknown>;
        return {...fields(market,['marketId','eventId','marketType','status','voids','description','startsTs','volume','openInterest','strike','subjectId']),
          outcomes:(market.outcomes as unknown[]).map(outcome=>{
            const o=outcome as Record<string,unknown>;
            return {...fields(o,['outcomeId','name','side','status','subjectId']),
              ...(validPrice(o.last)?{last:o.last}:{}),
              ...(isObject(o.bid)&&validPrice(o.bid.price)&&typeof o.bid.qty==='number'&&Number.isSafeInteger(o.bid.qty)&&o.bid.qty>0?
                {bid:{price:o.bid.price,qty:o.bid.qty}}:{})};
          })};
      });
      const events = [];
      for (const id of new Set(ranked.map(m=>(m as Record<string,unknown>).eventId as string))) {
        const event = await get('catalog/events/'+id);
        // Save only explicitly allowlisted public schema fields; retain unknown shape
        // through field names, never arbitrary provider values.
        if(!isObject(event)) throw new Error('Unexpected event response');
        const game = isObject(event.game)?event.game:undefined;
        events.push({...fields(event,['eventId','league','sport','status','startsTs','description','homeCompetitorId','awayCompetitorId']),
          keys:Object.keys(event).slice(0,30).map(k=>k.slice(0,60)),
          ...(game?{game:{...fields(game,['homeCompetitorId','awayCompetitorId','homeTeam','awayTeam','homeName','awayName']),
            keys:Object.keys(game).slice(0,30).map(k=>k.slice(0,60)),
            home:fields(game.home,['competitorId','name','shortName','symbol']),
            away:fields(game.away,['competitorId','name','shortName','symbol'])}}:{}),
          competitors:Array.isArray(event.competitors)?event.competitors.slice(0,2).map(c=>fields(c,['competitorId','name','shortName','symbol'])):[]});
      }
      samples.push({league,marketTypes:types,pageCount:marketItems.length,partialCoverage:page.next!=null,markets:marketSamples,events});
    }
    const nba = samples.find(s=>s.league==='NBA');
    const nbaMarkets = (nba?.markets??[]) as Array<{outcomes:Array<{bid?:{price:string;qty:number}}> }>;
    const sawQuote = nbaMarkets.some(m=>m.outcomes.some(o=>!!o.bid));
    const sawEvent = Array.isArray(nba?.events)&&nba.events.some(e=>isObject(e)&&e.league==='NBA'&&nbaMarkets.length>0&&((nba?.markets??[]) as Record<string,unknown>[]).some(m=>m.eventId===e.eventId));
    return response({source:'Novig production public API via Cloudflare preview Worker',probeRevision:'league-shape-v2',retrievedAt:new Date().toISOString(),
      leagues:leagues.slice(0,100),checks,samples,verified:sawQuote&&sawEvent,note:'Bounded diagnostic samples only; no quote normalization or coverage guarantee.'},sawQuote&&sawEvent?200:502);
  } catch(e) {
    return response({source:'Novig production public API via Cloudflare preview Worker',probeRevision:'league-shape-v2',retrievedAt:new Date().toISOString(),
      checks,samples,verified:false,error:e instanceof Error?e.message:'Verification failed'},502);
  }
}
