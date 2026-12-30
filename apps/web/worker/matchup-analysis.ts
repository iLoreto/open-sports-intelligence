import { EspnResponseError, espnErrorFields, fetchEspnJson } from '../../sports-mcp-core/espn-service.ts';

import type { AnalysisPayloadProbe } from './diagnostics.ts';
import { providerSnapshotId } from './provider-snapshot.ts';

const SITE = 'https://site.api.espn.com/apis/site/v2/sports/';
const STANDINGS = 'https://site.api.espn.com/apis/v2/sports/';

export const espnTeamSports = {
  nba: 'basketball/nba',
  nfl: 'football/nfl',
  nhl: 'hockey/nhl',
  mlb: 'baseball/mlb',
  wnba: 'basketball/wnba',
  ncaaf: 'football/college-football',
  ncaam: 'basketball/mens-college-basketball',
  ncaav: 'volleyball/womens-college-volleyball'
} as const;

export type EspnTeamSport = keyof typeof espnTeamSports;
export const espnDeepDiveSports = {
  ...espnTeamSports,
  epl: 'soccer/eng.1', champions: 'soccer/uefa.champions',
  seriea: 'soccer/ita.1', laliga: 'soccer/esp.1', bundesliga: 'soccer/ger.1',
  ligue1: 'soccer/fra.1', ligamx: 'soccer/mex.1', mls: 'soccer/usa.1'
} as const;
export type EspnDeepDiveSport = keyof typeof espnDeepDiveSports;
import { espnScoreValue, type EspnScore } from '../../sports-mcp-core/espn-score.ts';
export { espnScoreValue, type EspnScore } from '../../sports-mcp-core/espn-score.ts';

type Team = { id?: string; displayName?: string; name?: string; groups?: {id?:unknown;isConference?:unknown;parent?:{id?:unknown}} };
type AnalysisTeam = {id:string;name:string;conferenceId?:string};
type Competitor = { team?: Team; score?: EspnScore; homeAway?: string };
type Status = { type?: { completed?: boolean } };
type Competition = { date?: string; status?: Status; competitors?: Competitor[] };
type Game = { id?: string; date?: string; status?: Status; competitions?: Competition[] };
type Injury = { athlete?: { displayName?: string }; status?: string; date?: string; details?: { type?: string }; shortComment?: string };
type InjuryGroup = { team?: Team; id?: string; injuries?: Injury[] };
type Summary = { header?: { season?: { year?: number }; competitions?: Competition[] }; injuries?: InjuryGroup[] };
type StandingEntry = { team?: Team; stats?: { name?: string; value?: number; displayValue?: string; summary?: string }[] };
type StandingGroup = { id?: string; isConference?: boolean; name?: string; standings?: { entries?: StandingEntry[] }; children?: StandingGroup[] };
type Poll = { name?: string; ranks?: { current?: number; team?: Team }[] };
type PastGame = { id: string; date: string; dateMs: number; teams: { id: string; name: string; score: number; homeAway: string | null }[] };

async function fetchJson<T>(url: string, signal: AbortSignal, fetcher: typeof fetch = fetch, probe?: AnalysisPayloadProbe): Promise<T> {
  return await fetchEspnJson(url, fetcher, 'web-analysis', signal, probe?.(url)) as unknown as T;
}
// Project while the provider object is in scope, but defer a malformed-data
// error until the original request-wide abort check has run.
async function project<T,R>(source:Promise<T>, select:(value:T)=>R):Promise<{value:R}|{error:unknown}>{
  try{return {value:select(await source)};}catch(error){return {error};}
}
function projected<T>(result:{value:T}|{error:unknown}):T{
  if('error' in result)throw result.error;
  return result.value;
}

// Keep upstream status separate from the API's status. In particular, ESPN
// HTTP 401/403 is not an authentication or entitlement failure for our users.
export function analysisFailure(error: unknown, fallback: string) {
  return {
    error: error instanceof EspnResponseError ? error.message : fallback,
    source: 'ESPN',
    attemptedAt: new Date().toISOString(),
    ...(error instanceof EspnResponseError ? espnErrorFields(error) : {})
  };
}

function getStanding(group: StandingGroup | null, teamId: string): { rank: number | null; group: string | null; record: string | null } | null {
  if (!group) return null;
  const row = group.standings?.entries?.find(entry => entry.team?.id === teamId);
  if (row) {
    const stats = new Map(row.stats?.map(stat => [stat.name, stat]));
    const seed = stats.get('playoffSeed')?.value;
    const wins = stats.get('wins')?.displayValue;
    const losses = stats.get('losses')?.displayValue;
    const ties = stats.get('ties')?.value ?? stats.get('otLosses')?.value;
    const record = stats.get('overall')?.summary ?? (wins !== undefined && losses !== undefined
      ? wins + '–' + losses + (ties ? '–' + ties : '') : null);
    return { rank: seed && seed > 0 && !/^NCAA Division\b/i.test(group.name ?? '') ? seed : null, group: group.name ?? null, record };
  }
  for (const child of group.children ?? []) {
    const found = getStanding(child, teamId);
    if (found) return found;
  }
  return null;
}

// ESPN NCAAM league-wide standings can exceed the existing 4 MiB cap.
// Use its own conference identifiers, never infer affiliation from a name,
// and reject division IDs or malformed metadata. This stays internal.
function conferenceId(team: Team | undefined): string | undefined {
  const g=team?.groups;
  return g?.isConference===true && typeof g.id==='string' && /^[1-9][0-9]{0,11}$/.test(g.id) &&
    typeof g.parent?.id==='string' && /^[1-9][0-9]{0,11}$/.test(g.parent.id) && g.parent.id!==g.id ? g.id:undefined;
}

async function loadStandings(league: EspnDeepDiveSport, teams: AnalysisTeam[], signal:AbortSignal,
  fetcher:typeof fetch|undefined, probe:AnalysisPayloadProbe|undefined) {
  const endpoint=STANDINGS+espnDeepDiveSports[league]+'/standings';
  // Retain the old bounded league request if either affiliation is unknown.
  // A scoped provider failure is not a reason to retry the known oversized
  // league response, or to substitute another conference's standings.
  if(league!=='ncaam'||teams.some(t=>!t.conferenceId)){
    const group=await fetchJson<StandingGroup>(endpoint,signal,fetcher,probe).catch(()=>null);
    return teams.map(team=>getStanding(group,team.id));
  }
  const ids=[...new Set(teams.map(t=>t.conferenceId!))];
  const groups=new Map(await Promise.all(ids.map(async id=>{
    const group=await fetchJson<StandingGroup>(endpoint+'?group='+id,signal,fetcher,probe).catch(()=>null);
    return [id,group?.id===id&&group.isConference===true&&typeof group.name==='string'&&group.name.trim()?group:null] as const;
  })));
  return teams.map(team=>getStanding(groups.get(team.conferenceId!)??null,team.id));
}

// Compact a single provider schedule as soon as it arrives. Never retain every
// large raw event object until all team/season requests have completed.
function completedGames(schedule: Game[], before: number): PastGame[] {
  const result = new Map<string, PastGame>();
  for (const event of schedule) {
    const game = event.competitions?.[0];
    const ended = event.status?.type?.completed ?? game?.status?.type?.completed;
    const date = event.date || game?.date;
    if (!ended || !event.id || !date) continue;
    const dateMs = Date.parse(date);
    if (!(dateMs < before)) continue;
    const teams = (game?.competitors ?? []).map(({ team, score, homeAway }) => ({
      id: team?.id || '', name: team?.displayName || team?.name || '', score: espnScoreValue(score), homeAway: homeAway === 'home' || homeAway === 'away' ? homeAway : null
    }));
    if (teams.length !== 2 || teams.some(team => !team.id || !team.name || !Number.isFinite(team.score))) continue;
    result.set(event.id, { id: event.id, date, dateMs, teams });
  }
  return [...result.values()];
}

// Merge in the original team/season order: last valid duplicate wins, with
// original insertion order retained for equal timestamps. The order of
// resolved promises must never determine the canonical snapshot.
function mergeCompletedGames(histories: {games:PastGame[]}[]): PastGame[] {
  const result = new Map<string,PastGame>();
  for (const history of histories) for (const game of history.games) result.set(game.id, game);
  return [...result.values()].sort((a,b)=>b.dateMs-a.dateMs);
}

export async function getMatchupAnalysis(league: EspnDeepDiveSport, eventId: string, signal: AbortSignal, options: {deep?:boolean;fetcher?:typeof fetch;probe?:AnalysisPayloadProbe} = {}) {
  const sport = espnDeepDiveSports[league];
  const summary = await fetchJson<Summary>(SITE + sport + '/summary?event=' + eventId, signal, options.fetcher, options.probe);
  const competition = Array.isArray(summary.header?.competitions) ? summary.header.competitions[0] : undefined;
  const teams = (Array.isArray(competition?.competitors) ? competition.competitors : []).map(contender => ({
    id: contender?.team?.id || '', name: contender?.team?.displayName || contender?.team?.name || '',
    conferenceId: league==='ncaam'?conferenceId(contender?.team):undefined
  }));
  if (teams.length !== 2 || teams.some(team => !/^\d+$/.test(team.id) || !team.name) || teams[0].id === teams[1].id) {
    throw new EspnResponseError('schema', 'ESPN did not return two teams for this game');
  }

  return analyzeTeams(league, teams, signal, { ...options, eventId, competition, season: summary.header?.season?.year, summaryInjuries: summary.injuries });
}

export async function getTeamComparisonAnalysis(league: EspnDeepDiveSport, leftPath: string, rightPath: string, sample: number, signal: AbortSignal, fetcher: typeof fetch = fetch, probe?:AnalysisPayloadProbe) {
  const sport = espnDeepDiveSports[league];
  // Resolve app NBA abbreviations or ESPN numeric IDs against the provider, never equate local NBA IDs with ESPN IDs.
  const teams = await Promise.all([leftPath,rightPath].map(async path => {
    if (!/^(?:[0-9]{1,12}|[a-z]{2,4})$/.test(path)) throw new Error('Invalid team identifier');
    const profile = await fetchJson<{team?:Team}>(SITE + sport + '/teams/' + path, signal, fetcher, probe);
    const id = String(profile.team?.id ?? ''), name = profile.team?.displayName || profile.team?.name || '';
    if (!/^[0-9]{1,12}$/.test(id) || !name || (/^[0-9]+$/.test(path) && id !== path)) throw new EspnResponseError('schema', 'ESPN team identity unavailable');
    return {id,name,conferenceId:league==='ncaam'?conferenceId(profile.team):undefined};
  }));
  if (teams[0].id === teams[1].id) throw new Error('Select two different teams');
  return analyzeTeams(league,teams,signal,{deep:true,requestedSample:sample,fetcher,probe});
}

async function analyzeTeams(league: EspnDeepDiveSport, teams:AnalysisTeam[], signal:AbortSignal, options:{deep?:boolean;eventId?:string;competition?:Competition;season?:number;summaryInjuries?:InjuryGroup[];requestedSample?:number;fetcher?:typeof fetch;probe?:AnalysisPayloadProbe}) {
  const sport=espnDeepDiveSports[league], competition=options.competition, eventId=options.eventId;
  const requestedSample=options.requestedSample ?? (options.deep?10:5);
  const sample=options.deep?Math.max(10,requestedSample):5;
  const season = options.season;
  const historySeasons = league === 'nfl' || league === 'ncaaf' ? 5 : 2;
  const year=new Date().getUTCFullYear();
  const seasons = season ? Array.from({ length: historySeasons }, (_, index) => String(season - index)) : eventId ? [''] : Array.from({length:Math.max(3,historySeasons)},(_,index)=>String(year+1-index));
  const kickoff = Date.parse(competition?.date ?? '');
  const before = Math.min(Date.now(), Number.isFinite(kickoff) ? kickoff : Date.now());
  const college = league.startsWith('ncaa');
  // Release league-wide metadata as each provider request completes. Only the
  // selected teams' normalized values survive while schedules are in flight.
  // Fetch failures retain the old null semantics; projection errors propagate.
  const [standingProjection, pollProjection, injuryProjection, histories] = await Promise.all([
    project(loadStandings(league,teams,signal,options.fetcher,options.probe),standings=>standings),
    project(college ? fetchJson<{ rankings?: Poll[] }>(SITE + sport + '/rankings', signal, options.fetcher, options.probe).catch(() => null) : Promise.resolve(null),
      poll=>{
        const ranking=poll?.rankings?.find(p=>/AP Top 25|AVCA/i.test(p.name??'')&&p.ranks?.length)??poll?.rankings?.find(p=>p.ranks?.length);
        return teams.map(team=>ranking?{name:ranking.name||'ESPN poll',rank:ranking.ranks?.find(row=>row.team?.id===team.id)?.current??null}:null);
      }),
    project(Array.isArray(options.summaryInjuries) ? Promise.resolve({ injuries: options.summaryInjuries }) :
      fetchJson<{ injuries?: InjuryGroup[] }>(SITE + sport + '/injuries?limit=1000', signal, options.fetcher, options.probe).catch(() => null),
      feed=>teams.map(team=>{
        const group=feed?.injuries?.find(row=>(row.team?.id??row.id)===team.id);
        return Array.isArray(group?.injuries)?group.injuries
          .filter(injury=>injury.athlete?.displayName&&!/^(active|available)$/i.test(injury.status??''))
          .map(injury=>({player:injury.athlete?.displayName??'',status:injury.status??null,
            detail:injury.details?.type||injury.shortComment||null,updatedAt:injury.date??null})):null;
      })),
    Promise.all(teams.map(async team => {
      const results = await Promise.allSettled(seasons.map(async (year):Promise<{games:PastGame[]}|{normalizationError:unknown}> => {
        const payload = await fetchJson<{ events?: Game[] }>(SITE + sport + '/teams/' + team.id + '/schedule' +
          (year ? '?season=' + year : ''), signal, options.fetcher, options.probe);
        if (!Array.isArray(payload.events)) throw new EspnResponseError('schema', 'ESPN schedule unavailable');
        // Provider fetch/schema failures remain partial-history evidence;
        // malformed event normalization must still fail the analysis rather
        // than silently convert an invalid row into an unavailable season.
        try { return {games:completedGames(payload.events,before)}; }
        catch(error) { return {normalizationError:error}; }
      }));
      return {
        games: results.flatMap(result => {
          return result.status==='fulfilled'&&'games' in result.value ? result.value.games : [];
        }),
        partial: results.some(result => result.status === 'rejected'),
        normalizationFailure: results.find(result=>result.status==='fulfilled'&&'normalizationError' in result.value)
      };
    }))
  ]);
  signal.throwIfAborted();
  for(const history of histories){
    const failure=history.normalizationFailure;
    if(failure?.status==='fulfilled'&&'normalizationError' in failure.value)throw failure.value.normalizationError;
  }
  const polls=projected(pollProjection),standings=projected(standingProjection),injuriesByTeam=projected(injuryProjection);
  const games = mergeCompletedGames(histories);
  // One bounded selection pass instead of allocating a filtered full history
  // for each team and then filtering it again for head-to-head. Keep scanning
  // until H2H is full too: older meetings can be outside either recent sample.
  const [leftId,rightId]=teams.map(t=>t.id);
  const recentGames:PastGame[][]=[[],[]];
  const meetings:PastGame[]=[];
  for(const game of games){
    const [a,b]=game.teams;
    const left=a.id===leftId||b.id===leftId, right=a.id===rightId||b.id===rightId;
    if(left&&recentGames[0].length<sample)recentGames[0].push(game);
    if(right&&recentGames[1].length<sample)recentGames[1].push(game);
    if(left&&right&&meetings.length<sample)meetings.push(game);
    if(recentGames.every(rows=>rows.length===sample)&&meetings.length===sample)break;
  }
  const teamData = teams.map((team, index) => {
    const recent = recentGames[index].map(game => {
        const [first, second] = game.teams;
        const [subject, opponent] = first.id === team.id ? [first, second] : [second, first];
        return { date: game.date, opponent: opponent.name, scored: subject.score, allowed: opponent.score,
          result: subject.score > opponent.score ? 'W' : subject.score < opponent.score ? 'L' : 'T',
          ...(options.deep ? {venue:subject.homeAway} : {}) };
      });
    return { id:team.id, name:team.name, poll: polls[index],
      standing:standings[index], recent, historyPartial: histories[index].partial, injuries:injuriesByTeam[index],
      ...(options.deep ? {venue: (competition?.competitors ?? []).find(c=>c.team?.id===team.id)?.homeAway ?? null} : {}) };
  });
  const headToHead = meetings.map(game => ({
      date: game.date, scores: teams.map(team => game.teams.find(contender => contender.id === team.id)!.score),
      ...(options.deep ? {venues:teams.map(team=>game.teams.find(contender=>contender.id===team.id)!.homeAway)} : {})
    }));
  const snapshotId = await providerSnapshotId({league,eventId:eventId??null,eventDate:competition?.date??null,teams:teamData,headToHead,seasons,historyPartial:histories.some(history=>history.partial)});
  return { source: 'ESPN', snapshotId, fetchedAt: new Date().toISOString(), teams: teamData, headToHead,
    historyPartial: histories.some(history => history.partial),
    ...(options.deep ? {eventId,league,eventDate:competition?.date ?? null,historySeasons:seasons,requestedSample} : {}) };
}
