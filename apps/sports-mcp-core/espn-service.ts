// Shared ESPN read-only provider contract. No transport-specific authorization here.
// Callers retain their existing access policy. Nations League is internal to the web monitor.
export const espnLeagues: Record<string, string> = {
  nba: 'basketball/nba', wnba: 'basketball/wnba', nfl: 'football/nfl',
  nhl: 'hockey/nhl', mlb: 'baseball/mlb', atp: 'tennis/atp', wta: 'tennis/wta',
  epl: 'soccer/eng.1', champions: 'soccer/uefa.champions',
  seriea: 'soccer/ita.1', laliga: 'soccer/esp.1', ufc: 'mma/ufc'
};
const portalLeagues: Record<string,string> = { ...espnLeagues, nations: 'soccer/uefa.nations' };
const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
export function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{8}$/.test(value)) return false;
  const iso = value.slice(0, 4) + '-' + value.slice(4, 6) + '-' + value.slice(6);
  const d = new Date(iso + 'T00:00:00Z');
  return Number.isFinite(d.valueOf()) && d.toISOString().slice(0, 10) === iso;
}
function numericId(value: unknown): value is string { return typeof value === 'string' && /^\d{1,12}$/.test(value); }
class PayloadLimitError extends Error {}
export async function readLimited(stream: ReadableStream<Uint8Array> | null, max: number, limitMessage = 'Payload exceeds size limit', onBytes?: (size: number) => void): Promise<string> {
  if (!stream) return '';
  const reader = stream.getReader();
  let bytes = new Uint8Array(0);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const next = size + value.byteLength;
      if (next > max) { await reader.cancel().catch(() => {}); throw new PayloadLimitError(limitMessage); }
      if (next > bytes.byteLength) {
        // Amortized growth, capped at max. Retain neither one backing buffer
        // per chunk nor borrowed views from potentially reused stream buffers.
        const grown = new Uint8Array(Math.min(max, Math.max(next, 8192, bytes.byteLength * 2)));
        grown.set(bytes.subarray(0,size));
        bytes = grown;
      }
      bytes.set(value,size);
      size = next;
    }
    // Decode once, after the decoded-byte ceiling has been enforced. Large
    // ESPN schedules/injury feeds otherwise pay streaming decode and string
    // concatenation costs for every chunk, including data later discarded.
    if (onBytes) { try { onBytes(size); } catch {} }
    return size ? new TextDecoder().decode(bytes.subarray(0,size)) : '';
  } finally { reader.releaseLock(); }
}

// One low-level provider fetch for the gateway, web, and dedicated sport adapters.
// Only measured league-wide injury routes use enlarged input bounds.
// NFL's observed 800-record payload is 8.78 MB; all other routes retain their profiles.
const injuryLimits: Record<string, number> = {
  nba: 4 * 1024 * 1024, nhl: 4 * 1024 * 1024, mlb: 4 * 1024 * 1024, nfl: 12 * 1024 * 1024
};
export const normalizedInjuryLeague = (league: unknown): league is string =>
  typeof league === 'string' && Object.hasOwn(injuryLimits, league);
const injuryRouteLimits = new Map(Object.entries(injuryLimits).map(([league,max]) =>
  ['https://site.api.espn.com/apis/site/v2/sports/' + espnLeagues[league] + '/injuries',max]));

const allowedHosts = new Set(['site.api.espn.com','site.web.api.espn.com','sports.core.api.espn.com']);
export type EspnErrorKind = 'http' | 'schema' | 'timeout' | 'network' | 'invalid_json' | 'oversize' | 'missing_body' | 'not_found' | 'ambiguous';
export class EspnResponseError extends Error {
  readonly kind: EspnErrorKind;
  readonly status?: number;
  constructor(kind: EspnErrorKind, message: string, status?: number) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

export function espnErrorFields(error: EspnResponseError) {
  return { errorCode: error.kind, ...(error.status === undefined ? {} : { httpStatus: error.status }) };
}

// Internal diagnostic only: actual bytes read from the response stream, not
// Content-Length (which may describe a compressed transfer). No payload data.
export type EspnPayloadStage = 'body_ready' | 'parse_start' | 'parse_end' | 'parse_error' | 'http_error' | 'oversize' | 'missing_body';
export type EspnPayloadObserver = (sample: {stage:EspnPayloadStage; payloadBytes:number|null; limitBytes:number; httpStatus:number}) => void;

// Preserve per-caller limits except exact measured injury routes (#118).
// Profiles are selected by internal adapters, never by caller tool arguments.
export async function fetchEspnJson(url: string, fetcher: typeof fetch, profile: 'gateway' | 'dedicated' | 'web-analysis', requestSignal?: AbortSignal, observer?: EspnPayloadObserver): Promise<Record<string, unknown>> {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !allowedHosts.has(u.hostname) || u.port || u.username || u.password)
    throw new Error('Provider not allowed');
  const dedicated = profile === 'dedicated';
  const web = profile === 'web-analysis';
  requestSignal?.throwIfAborted();
  const timeoutSignal = AbortSignal.timeout(web ? 10000 : 12000);
  const signal = requestSignal ? AbortSignal.any([requestSignal, timeoutSignal]) : timeoutSignal;
  const transferError = (error: unknown) => {
    requestSignal?.throwIfAborted();
    return timeoutSignal.aborted || (error instanceof Error && error.name === 'TimeoutError')
      ? new EspnResponseError('timeout', 'ESPN request timed out')
      : new EspnResponseError('network', 'ESPN network or response stream unavailable');
  };
  // Web analysis previously had no response ceiling. Bound its larger
  // summaries/schedules while preserving existing MCP profiles. Only the
  // exact league-wide injury URL and the web's existing query qualify for
  // its measured exception.
  const webInjuryLimit = web && url.endsWith('?limit=1000')
    ? injuryRouteLimits.get(url.slice(0, -'?limit=1000'.length)) : undefined;
  const maxBytes = injuryRouteLimits.get(url) ?? webInjuryLimit ??
    (web ? 4 * 1024 * 1024 : dedicated ? 1024 * 1024 : 512 * 1024);
  let response: Response;
  try {
    response = await fetcher(url, {
      headers: { Accept: 'application/json' },
      redirect: dedicated ? 'error' : 'manual',
      signal
    });
  } catch (error) { throw transferError(error); }
  requestSignal?.throwIfAborted();
  let payloadBytes: number|null = null;
  // Observation is restricted to the web-analysis profile and cannot change
  // the existing stream, parser, error mapping or provider authorization.
  const notify = web && observer ? (stage: EspnPayloadStage) => {
    try { observer({stage,payloadBytes,limitBytes:maxBytes,httpStatus:response.status}); } catch {}
  } : undefined;
  if (!response.ok) {
    notify?.('http_error');
    throw new EspnResponseError('http', 'ESPN HTTP ' + response.status, response.status);
  }
  if (!response.body) {
    notify?.('missing_body');
    throw new EspnResponseError('missing_body', 'Missing response body');
  }
  let raw: string;
  try {
    raw = await readLimited(response.body, maxBytes,
      dedicated ? 'Payload exceeds limit' : 'Payload exceeds size limit',
      notify ? size => { payloadBytes=size; notify('body_ready'); } : undefined);
  } catch (error) {
    if (error instanceof PayloadLimitError) {
      notify?.('oversize');
      throw new EspnResponseError('oversize', error.message);
    }
    throw transferError(error);
  }
  requestSignal?.throwIfAborted();
  let data: unknown;
  notify?.('parse_start');
  try { data = JSON.parse(raw); }
  catch {
    notify?.('parse_error');
    throw new EspnResponseError('invalid_json', 'ESPN returned invalid JSON');
  }
  notify?.('parse_end');
  if (!isObject(data) || data.error || data.errors) throw new EspnResponseError('schema', 'Unexpected ESPN payload');
  return data;
}

// The verified NBA/NFL/NHL/MLB injury responses group records by provider team.
// Do not forward nested athlete/team logos, links, notes or market fields.
function normalizeLeagueInjuries(data: Record<string, unknown>) {
  if (!Array.isArray(data.injuries)) throw new EspnResponseError('schema', 'Missing ESPN injury groups');
  const label = (v: unknown, max = 160): string | null =>
    typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null;
  const date = (v: unknown): string | null =>
    typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(?:T.*Z)?$/.test(v) &&
    validDate(v.slice(0,10).replaceAll('-','')) && Number.isFinite(Date.parse(v)) ? v : null;
  const groups = [];
  let providerRecords = 0, returnedRecords = 0, omittedRecords = 0, invalidGroups = 0;
  for (const group of data.injuries) {
    if (!isObject(group) || !Array.isArray(group.injuries)) { invalidGroups++; continue; }
    const teamId = numericId(group.id) ? group.id : null;
    const team = label(group.displayName);
    const injuries = [];
    for (const raw of group.injuries) {
      providerRecords++;
      const athlete = isObject(raw) && isObject(raw.athlete) ? raw.athlete : null;
      const fullName = athlete && (label(athlete.fullName) ??
        (label(athlete.firstName) && label(athlete.lastName) ? label(athlete.firstName + ' ' + athlete.lastName) : null));
      const status = isObject(raw) ? label(raw.status) : null;
      const athleteTeam = athlete && isObject(athlete.team) ? athlete.team : null;
      if (!teamId || !team || !fullName || !status || !isObject(raw) || (athleteTeam && numericId(athleteTeam.id) && athleteTeam.id !== teamId)) { omittedRecords++; continue; }
      const position = athlete && isObject(athlete.position) ? label(athlete.position.displayName) ?? label(athlete.position.abbreviation) : null;
      const details = isObject(raw.details) ? raw.details : {};
      injuries.push({fullName, position, status, reportedAt: date(raw.date),
        injuryType: label(details.type), location: label(details.location), side: label(details.side),
        detail: label(details.detail), reportedReturnDate: date(details.returnDate)});
      returnedRecords++;
    }
    if (!teamId || !team) { invalidGroups++; continue; }
    groups.push({teamId, team, injuries});
  }
  const normalized = {providerTimestamp: date(data.timestamp), injuries: groups,
    counts: {providerGroups: data.injuries.length, returnedGroups: groups.length, invalidGroups,
      providerRecords, returnedRecords, omittedRecords},
    partial: invalidGroups > 0 || omittedRecords > 0};
  // Bound the normalized output independently as well; never silently truncate.
  if (new TextEncoder().encode(JSON.stringify(normalized)).byteLength > 256 * 1024)
    throw new EspnResponseError('oversize', 'Normalized ESPN injuries exceed output limit');
  return normalized;
}

export type EspnResult =
  | { ok: true; value: { source: string; fetchedAt: string; coverage: string; data: Record<string, unknown> } }
  | { ok: false; value: { error: string; source?: string; fetchedAt?: string; errorCode?: EspnErrorKind; httpStatus?: number } };

export async function readEspn(name: string, args: Record<string, unknown>, fetcher: typeof fetch = fetch): Promise<EspnResult> {
  const fail = (error: string): EspnResult => ({ ok: false, value: { error } });
  if (typeof args.league !== 'string' || !Object.hasOwn(portalLeagues, args.league)) return fail('Unsupported league');
  if (args.league === 'nations' && name !== 'get_scoreboard') return fail('Unsupported league');
  if (name === 'get_ufc_fighter_history') {
    if (args.league !== 'ufc') return fail('UFC league required');
    return readUfcFighterHistory(args, fetcher);
  }
  const path = portalLeagues[args.league];
  const base = 'https://site.api.espn.com/apis/site/v2/sports/' + path;
  let url: string;
  switch (name) {
    case 'get_scoreboard': case 'get_schedule':
      if (!validDate(args.date)) return fail('Invalid YYYYMMDD date');
      url = base + '/scoreboard?dates=' + args.date + '&limit=100'; break;
    case 'get_game_stats':
      if (!numericId(args.eventId)) return fail('Invalid event ID');
      if (args.league === 'ufc') {
        if (!validDate(args.date)) return fail('UFC card/fight lookup requires a valid league-local YYYYMMDD date from get_scoreboard');
        url = base + '/scoreboard?dates=' + args.date + '&limit=100';
      } else {
        if (args.date !== undefined) return fail('Date is supported for UFC game stats only');
        url = base + '/summary?event=' + args.eventId;
      }
      break;
    case 'get_ufc_fighter_profile':
      if (args.league !== 'ufc') return fail('UFC league required');
      if (!numericId(args.athleteId)) return fail('Invalid UFC athlete ID');
      url = 'https://sports.core.api.espn.com/v2/sports/mma/leagues/ufc/athletes/' + args.athleteId;
      break;
    case 'get_team_stats':
      if (!numericId(args.teamId)) return fail('Invalid team ID');
      url = base + '/teams/' + args.teamId; break;
    case 'get_injuries': url = base + '/injuries'; break;
    case 'get_standings': url = 'https://site.api.espn.com/apis/v2/sports/' + path + '/standings'; break;
    default: return fail('Unsupported operation');
  }
  // Preserve established MCP bounds and redirect policy across these migrated callers.
  const fetchedAt = new Date().toISOString();
  const providerFail = (error: string, details: {errorCode?: EspnErrorKind; httpStatus?: number} = {errorCode:'schema'}): EspnResult => ({ ok: false, value: { error, source: url, fetchedAt, ...details } });
  try {
    const data = await fetchEspnJson(url, fetcher, 'gateway');
    if (name === 'get_injuries' && normalizedInjuryLeague(args.league)) {
      return {ok:true,value:{source:url,fetchedAt,
        coverage:'ESPN reported '+args.league.toUpperCase()+' injuries only; provider timestamp and row counts included. Missing or omitted records are not evidence of availability. Return dates are provider estimates, not confirmed lineups. Completeness not guaranteed.',
        data:normalizeLeagueInjuries(data)}};
    }
    if ((name === 'get_scoreboard' || name === 'get_schedule') && !Array.isArray(data.events))
      return providerFail('ESPN scoreboard schema missing events');
    if (name === 'get_ufc_fighter_profile') {
      // Keep provider display units; numeric height/weight/reach semantics
      // and linked resources are not part of this profile contract.
      const label = (v: unknown): string | null =>
        typeof v === 'string' && v.trim().length > 0 && v.length <= 160 ? v.trim() : null;
      const category = (v: unknown): string | null =>
        label(v) ?? (isObject(v) ? label(v.text) ?? label(v.displayName) ?? label(v.name) : null);
      const fullName = label(data.fullName);
      if (data.id !== args.athleteId || !fullName)
        return providerFail('ESPN UFC athlete identity mismatch or missing full name');
      const dob = label(data.dateOfBirth);
      const dobDate = dob?.slice(0,10) ?? '';
      const dateOfBirth = /^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(dob ?? '') &&
        validDate(dobDate.replaceAll('-','')) && Date.parse(dobDate) <= Date.now() ? dobDate : null;
      const profile = {
        athleteId: args.athleteId, fullName,
        age: typeof data.age === 'number' && Number.isInteger(data.age) && data.age > 0 && data.age < 120 ? data.age : null,
        dateOfBirth, heightDisplay: label(data.displayHeight), weightDisplay: label(data.displayWeight),
        reachDisplay: label(data.displayReach), stance: category(data.stance),
        weightClass: category(data.weightClass), association: category(data.association)
      };
      return { ok: true, value: { source: url, fetchedAt,
        coverage: 'Current ESPN athlete profile; provider display units preserved, nullable fields not verified when absent. Profile weight is not an official weigh-in. Not a historical snapshot, career log or statistics feed.',
        data: { ...profile, missingFields: Object.entries(profile).filter(([,v])=>v===null).map(([k])=>k) }
      } };
    }
    if (name === 'get_game_stats' && args.league === 'ufc') {
      // ESPN MMA scoreboards nest bouts in card.competitions. Card IDs and
      // competition IDs are different; do not call the team-sport summary
      // endpoint or follow untrusted provider $ref URLs.
      if (!Array.isArray(data.events)) return providerFail('ESPN UFC scoreboard schema missing events');
      const matches: { card: Record<string, unknown>; bout?: Record<string, unknown> }[] = [];
      for (const card of data.events) {
        if (!isObject(card) || !numericId(card.id) || !Array.isArray(card.competitions))
          return providerFail('Unexpected ESPN UFC card schema');
        if (card.id === args.eventId) matches.push({ card });
        for (const bout of card.competitions) {
          if (!isObject(bout) || !numericId(bout.id)) return providerFail('Unexpected ESPN UFC bout schema');
          if (bout.id === args.eventId) matches.push({ card, bout });
        }
      }
      if (matches.length !== 1) return providerFail(matches.length
        ? 'Ambiguous ESPN UFC card/fight ID'
        : 'ESPN UFC card/fight ID not found in dated scoreboard; coverage may be incomplete', {errorCode:matches.length?'ambiguous':'not_found'});
      const { card, bout } = matches[0];
      return { ok: true, value: {
        source: url, fetchedAt,
        coverage: 'ESPN dated scoreboard only; fighter records, status and bout metadata as reported. Not a detailed fight-statistics, weigh-in or historical fighter feed. Completeness not guaranteed.',
        data: { matchedIdType: bout ? 'bout' : 'card', events: [bout ? { ...card, competitions: [bout] } : card] }
      } };
    }
    return { ok: true, value: { source: url, fetchedAt, coverage: 'Provider-reported; completeness not guaranteed. Empty events do not prove no matches.', data } };
  } catch (error) {
    if (error instanceof EspnResponseError)
      return providerFail(error.kind === 'schema' ? 'Unexpected ESPN response' : error.message, espnErrorFields(error));
    return {ok:false,value:{error:'ESPN service unavailable',source:url,fetchedAt}};
  }
}


// #139: bounded, caller-selected historical samples from the verified UFC
// scoreboard route. This is not a complete career log or a point-in-time archive.
async function readUfcFighterHistory(args: Record<string, unknown>, fetcher: typeof fetch): Promise<EspnResult> {
  const fail = (error: string): EspnResult => ({ ok: false, value: { error } });
  const { athleteId, cutoff } = args;
  if (!numericId(athleteId) || !validDate(cutoff))
    return fail('Provide a numeric athleteId and UTC exclusive cutoff YYYYMMDD');
  const cutoffMs = Date.parse(cutoff.slice(0,4)+'-'+cutoff.slice(4,6)+'-'+cutoff.slice(6)+'T00:00:00Z');
  if (cutoffMs > Date.now()) return fail('Cutoff must not be in the future');
  const source = 'https://site.api.espn.com/apis/site/v2/sports/mma/ufc/scoreboard';
  const fetchedAt = new Date().toISOString();
  type Candidate = {cardId:string;boutId:string;day:string;gameDate:string;opponentId:string};
  let discovery: {source:string;fetchedAt:string;listedEvents:number;malformedRows:number;unsupportedRows:number;excludedRows:number;eligibleDates:number;selected:Candidate[]} | undefined;
  let days: string[];
  if (args.dates === undefined) {
    const indexSource='https://site.web.api.espn.com/apis/common/v3/sports/mma/ufc/athletes/'+athleteId;
    const indexFetchedAt=new Date().toISOString();
    const indexFail=(error:string,details:{errorCode?:EspnErrorKind;httpStatus?:number}={}):EspnResult=>({ok:false,value:{error,source:indexSource,fetchedAt:indexFetchedAt,...details}});
    let index:Record<string,unknown>;
    try { index=await fetchEspnJson(indexSource,fetcher,'gateway'); }
    catch(error) {
      return error instanceof EspnResponseError
        ? indexFail(error.message,espnErrorFields(error))
        : indexFail('ESPN UFC athlete event index unavailable or invalid; use explicit dates');
    }
    if(!isObject(index.athlete)||index.athlete.id!==athleteId||typeof index.athlete.fullName!=='string'||!index.athlete.fullName.trim()||
        !Array.isArray(index.events)||!isObject(index.eventsMap))
      return indexFail('ESPN UFC athlete event index identity or schema mismatch',{errorCode:'schema'});
    const map=index.eventsMap;
    const eligible:Candidate[]=[];
    let malformedRows=0,unsupportedRows=0,excludedRows=0;
    const seen=new Set<string>();
    const pacific=new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit'});
    for(const uid of index.events){
      if(typeof uid!=='string'){malformedRows++;continue;}
      if(seen.has(uid))continue;
      seen.add(uid);
      // Live common-athlete schema: events are UID strings indexing eventsMap.
      // Reject other sports/leagues rather than assuming UFC identity.
      const match=/^s:3301~l:3321~e:(\d{1,12})~c:(\d{1,12})$/.exec(uid);
      if(!match){unsupportedRows++;continue;}
      const entry=Object.hasOwn(map,uid)?map[uid]:null;
      if(!isObject(entry)||entry.uid!==uid||entry.id!==match[1]||!isObject(entry.opponent)||!numericId(entry.opponent.id)||
          entry.opponent.id===athleteId||typeof entry.gameDate!=='string'||
          !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(entry.gameDate)){
        malformedRows++;continue;
      }
      const time=Date.parse(entry.gameDate);
      if(!Number.isFinite(time)){malformedRows++;continue;}
      if(time>=cutoffMs){excludedRows++;continue;}
      const parts=pacific.formatToParts(new Date(time));
      const day=['year','month','day'].map(k=>parts.find(p=>p.type===k)?.value??'').join('');
      if(!validDate(day)){malformedRows++;continue;}
      eligible.push({cardId:match[1],boutId:match[2],day,gameDate:new Date(time).toISOString(),opponentId:entry.opponent.id});
    }
    eligible.sort((a,b)=>b.gameDate.localeCompare(a.gameDate)||a.boutId.localeCompare(b.boutId));
    const allDays=[...new Set(eligible.map(x=>x.day))];
    days=allDays.slice(0,10);
    if(!days.length)return indexFail('No eligible dated UFC events in athlete index; coverage incomplete, use explicit dates',{errorCode:'not_found'});
    discovery={source:indexSource,fetchedAt:indexFetchedAt,listedEvents:index.events.length,malformedRows,unsupportedRows,excludedRows,
      eligibleDates:allDays.length,selected:eligible.filter(x=>days.includes(x.day))};
  } else {
    const dates=args.dates;
    if(!Array.isArray(dates)||dates.length<1||dates.length>10||dates.some(d=>!validDate(d)||d>cutoff)||new Set(dates).size!==dates.length)
      return fail('Provide 1–10 unique league-local scoreboard dates no later than cutoff');
    days=[...dates].sort().reverse() as string[];
  }
  type Bout = { cardId: string; boutId: string; date: string; opponentId: string; opponentName: string;
    fighterName: string; division: string | null; result: 'win' | 'loss' | 'unknown';
    scheduledRounds: number | null; source: string };
  const history = new Map<string, Bout>();
  const conflicts = new Set<string>();
  const sources: { date: string; source: string; fetchedAt: string | null; status: string; error?: string; errorCode?: EspnErrorKind; httpStatus?: number }[] = [];
  let malformed = 0;
  let excluded = 0;
  // Keep concurrent upstream connections below the Worker connection limit.
  for (let i = 0; i < days.length; i += 4) {
    const batch = days.slice(i, i+4);
    const responses = await Promise.all(batch.map(date => readEspn('get_scoreboard', {league:'ufc',date}, fetcher)));
    for (let j = 0; j < batch.length; j++) {
      const day = batch[j], response = responses[j];
      const url = source+'?dates='+day+'&limit=100';
      if (!response.ok) {
        sources.push({date:day,source:url,fetchedAt:response.value.fetchedAt??null,status:'error',error:response.value.error,errorCode:response.value.errorCode,httpStatus:response.value.httpStatus});
        continue;
      }
      const events = response.value.data.events as unknown[];
      sources.push({date:day,source:response.value.source,fetchedAt:response.value.fetchedAt,status:events.length?'retrieved':'empty'});
      for (const card of events) {
        if (!isObject(card) || !numericId(card.id) || !Array.isArray(card.competitions)) { malformed++; continue; }
        for (const bout of card.competitions) {
          if (!isObject(bout) || !numericId(bout.id) || !Array.isArray(bout.competitors)) { malformed++; continue; }
          const participants = bout.competitors.filter(isObject);
          if (!participants.some(p => p.id === athleteId)) continue;
          if (participants.length !== 2 || bout.competitors.length !== 2 || participants.filter(p=>p.id===athleteId).length!==1) {malformed++;continue;}
          const fighter = participants.find(p => p.id === athleteId)!;
          const opponent = participants.find(p => p.id !== athleteId)!;
          const name = (p: Record<string, unknown>) => isObject(p.athlete) && typeof p.athlete.fullName === 'string' && p.athlete.fullName.trim() ? p.athlete.fullName : null;
          const fighterName=name(fighter), opponentName=name(opponent);
          const status = isObject(bout.status) && isObject(bout.status.type) ? bout.status.type : null;
          const time = typeof bout.date === 'string' ? Date.parse(bout.date) : NaN;
          if (!status || !Number.isFinite(time) || !numericId(opponent.id) || !fighterName || !opponentName) {malformed++;continue;}
          if (status.completed !== true || status.state !== 'post' || time >= cutoffMs) {excluded++;continue;}
          if(discovery&&!discovery.selected.some(x=>x.cardId===card.id&&x.boutId===bout.id&&x.opponentId===opponent.id)){excluded++;continue;}
          const result = fighter.winner === true && opponent.winner === false ? 'win' :
            fighter.winner === false && opponent.winner === true ? 'loss' : 'unknown';
          const rounds = isObject(bout.format) && isObject(bout.format.regulation) ? bout.format.regulation.periods : null;
          const entry: Bout = {cardId:card.id,boutId:bout.id,date:new Date(time).toISOString(),opponentId:opponent.id,
            fighterName,opponentName,division:isObject(bout.type)&&typeof bout.type.abbreviation==='string'?bout.type.abbreviation:null,
            result,scheduledRounds:typeof rounds==='number'&&Number.isInteger(rounds)&&rounds>0?rounds:null,source:url};
          const key=bout.id, previous=history.get(key);
          if (previous) {
            const {source:oldSource,...oldData}=previous, {source:newSource,...newData}=entry;
            if (JSON.stringify(oldData)!==JSON.stringify(newData)) conflicts.add(key);
          } else history.set(key,entry);
        }
      }
    }
  }
  const bouts=[...history.values()].filter(b=>!conflicts.has(b.boutId)).sort((a,b)=>b.date.localeCompare(a.date)||a.boutId.localeCompare(b.boutId));
  const sample = (limit:number) => {
    const rows=bouts.slice(0,limit);
    return {sample:rows.length,wins:rows.filter(b=>b.result==='win').length,losses:rows.filter(b=>b.result==='loss').length,
      unknown:rows.filter(b=>b.result==='unknown').length,bouts:rows};
  };
  const latest=bouts[0];
  if (sources.every(s=>s.status==='error')) return {ok:false,value:{error:'All requested UFC scoreboard dates failed',source,fetchedAt}};
  return {ok:true,value:{source,fetchedAt,
    coverage:discovery?'Partial automatically discovered UFC event dates (up to ten Pacific-date probes); exact card, bout and opponent IDs cross-checked with completed scoreboards. Not guaranteed career history or as-of snapshot. Unknown outcomes are not draws; no finish methods, historical career records or forecasts inferred.':'Partial caller-selected dates only; not guaranteed career history or as-of snapshot. ESPN winner flags as retrieved today. Unknown outcomes are not draws. No historical career records, finish methods, round metrics or forecasts inferred.',
    data:{athleteId,cutoffUtc:new Date(cutoffMs).toISOString(),sources,malformedRows:malformed,excludedRows:excluded,
      ...(discovery?{historyMode:'automatic',discovery:{...discovery,selectedDates:days,
        unverifiedCandidates:discovery.selected.filter(x=>!bouts.some(b=>b.cardId===x.cardId&&b.boutId===x.boutId&&b.opponentId===x.opponentId)).map(x=>({cardId:x.cardId,boutId:x.boutId,day:x.day}))}}:{}),
      conflictingBoutIds:[...conflicts],matchedCompletedBouts:bouts.length,
      latestObservedFightDate:latest?.date??null,
      daysSinceLatestObservedFight:latest?Math.floor((cutoffMs-Date.parse(latest.date))/86400000):null,
      recent5:sample(5),recent10:sample(10)}}};
}
