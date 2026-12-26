import { NBA_TEAMS, NBA_ABBREVIATIONS, espnComparison } from '../../sports-mcp-core/nba-history.ts';
import type { MoneyPuckGateway } from './mcp.ts';
import { configured, isSportsOAuthPath } from './sports-oauth-flow.mjs';
import { handleDeepDive } from './deep-dive.ts';
import { espnScoreValue as scoreValue, espnTeamSports, getMatchupAnalysis, analysisFailure, type EspnScore, type EspnTeamSport } from './matchup-analysis.ts';
import { getNationsScoreboard } from './nations-scoreboard.ts';
import { moneyPuckComparison } from './moneypuck.ts';
import type { ScanDatabase } from './scan-cache.ts';
import { scanMarketQuotes } from './market-scan.ts';
import { observeRequest, traceId, recordProvider } from './diagnostics.ts';
import { webAction, limitAction, limitResponse } from './rate-limit.ts';
interface Environment extends MoneyPuckGateway { ASSETS: { fetch(request: Request): Promise<Response> }; DB?: ScanDatabase; DEEP_DIVE_ACCESS?: string; DEEP_DIVE_ENTITLEMENTS?: { fetch(request: Request): Promise<Response> } }
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
function validDate(value: string): boolean { return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)); }
export default {
  async fetch(request: Request, env: Environment, ctx?:unknown): Promise<Response> {
    return observeRequest(request, request => dispatch(request,env,ctx));
  }
};
async function dispatch(request: Request, env: Environment, ctx?:unknown): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/health') return request.method==='GET'?json({status:'ok'}):json({error:'Method not allowed'},405);
    if (url.pathname.startsWith('/mcp/')) return json({error:'Not found'},404);
    if (isSportsOAuthPath(url.pathname)) {
      if (!configured(env)) return new Response('Service not configured or disabled',{status:503,headers:{'Cache-Control':'no-store'}});
      const {default:ownerGateway}=await import('./sports-oauth.mjs');
      return ownerGateway.fetch(request,env,ctx);
    }
    const action=webAction(request);
    if(action){
      const failure=await limitAction(request,env,action);
      if(failure)return limitResponse(failure);
    }
    if (url.pathname === '/api/health') return json({ status: 'ok', activeSports: ['nba', 'tennis'], backgroundScanning: false });
    if (url.pathname === '/api/nhl/xg-comparison') {
      if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      const left = (url.searchParams.get('left') || '').toUpperCase();
      const right = (url.searchParams.get('right') || '').toUpperCase();
      return moneyPuckComparison(left,right,env,traceId(request));
    }
    if (url.pathname === '/api/tennis/status') return json({ message: 'Tennis data provider not configured. Challenger and ITF coverage must be verified.', configured: false }, 503);

    if (url.pathname === '/api/games/deep-dive' || url.pathname === '/api/teams/deep-dive') return handleDeepDive(request, env.DEEP_DIVE_ENTITLEMENTS, env.DEEP_DIVE_ACCESS, NBA_ABBREVIATIONS);
    if (url.pathname === '/api/games/analyze') {
      if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      const league = url.searchParams.get('league') || '';
      const game = url.searchParams.get('game') || '';
      if (!Object.hasOwn(espnTeamSports, league) || !/^\d{1,12}$/.test(game)) {
        return json({ error: 'Select a supported ESPN matchup.' }, 400);
      }
      const started = Date.now(), id = traceId(request);
      try {
        const report = await getMatchupAnalysis(league as EspnTeamSport, game, request.signal);
        recordProvider(id,'espn','espn_read','ok',started,{snapshotAt:report.fetchedAt,partial:report.historyPartial,httpStatus:200});
        return json(report);
      } catch (error) {
        const failure = analysisFailure(error, 'ESPN matchup analysis unavailable');
        recordProvider(id,'espn','espn_read',failure.errorCode?'provider_error':'service_or_provider_error',started,failure);
        return json(failure, 502);
      }
    }

    if (url.pathname === '/api/markets/scan') {
      if (request.method !== 'POST') return json({ error: 'Use the Scan button to initiate a POST request.' }, 405);
      return scanMarketQuotes(url.searchParams, request.signal, env.DB, fetch, traceId(request));
    }
    const leagueCompare = new RegExp('^/api/leagues/(nfl|nhl|mlb|wnba|ncaaf|ncaam|ncaav)/compare$').exec(url.pathname);
    if (leagueCompare) {
      if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      const league = leagueCompare[1];
      const sportPaths: Record<string, string> = { nfl:'football/nfl', nhl:'hockey/nhl', mlb:'baseball/mlb', wnba:'basketball/wnba', ncaaf:'football/college-football', ncaam:'basketball/mens-college-basketball', ncaav:'volleyball/womens-college-volleyball' };
      const left = url.searchParams.get('left'), right = url.searchParams.get('right');
      const sample = Number(url.searchParams.get('sample') || 5);
      if (!left || !right || left === right || !/^[0-9]+$/.test(left) || !/^[0-9]+$/.test(right) || ![5,10,20].includes(sample)) return json({ error:'Select two different teams and a valid game range.' },400);
      try {
        const now = new Date(); const start = new Date(now.getTime() - (league === 'nfl' || league === 'ncaaf' ? 160 : 210) * 86400000);
        const volleyball = league === 'ncaav';
        const paths: string[] = [];
        if (volleyball) {
          // ESPN volleyball scoreboards accept single dates. Use each selected team's season schedule for history.
          for (const season of new Set([start.getUTCFullYear(), now.getUTCFullYear()])) {
            for (const team of [left, right]) paths.push('teams/' + team + '/schedule?season=' + season);
          }
        } else {
          const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
          const fmt = (d: Date) => d.toISOString().slice(0,10).replace(/-/g,'');
          while (cursor <= now) {
            const y=cursor.getUTCFullYear(), m=cursor.getUTCMonth();
            const first = new Date(Math.max(start.getTime(),Date.UTC(y,m,1)));
            const last = new Date(Math.min(now.getTime(),Date.UTC(y,m+1,0)));
            paths.push('scoreboard?dates=' + fmt(first) + '-' + fmt(last) + '&limit=500');
            cursor.setUTCMonth(m+1);
          }
        }
        type Competitor = { homeAway?:string; score?:EspnScore; team?:{id?:string} };
        type EventStatus = { type?: { completed?: boolean } };
        type Event = { id?:string; date?:string; status?:EventStatus; competitions?:{status?:EventStatus; competitors?:Competitor[]}[] };
        const pages = await Promise.all(paths.map(async path => {
          const response = await fetch('https://site.api.espn.com/apis/site/v2/sports/' + sportPaths[league] + '/' + path, {signal:AbortSignal.timeout(12000)});
          if (!response.ok) throw new Error('ESPN history HTTP ' + response.status);
          const data = await response.json() as {events?:Event[]};
          if (!Array.isArray(data.events)) throw new Error('ESPN history schema changed');
          return data.events;
        }));
        const all = new Map<string,{id:string;date:string;home:string;away:string;hs:number;as:number}>();
        for (const event of pages.flat()) {
          const completed = event.status?.type?.completed ?? event.competitions?.[0]?.status?.type?.completed;
          if (!event.id || !event.date || !completed) continue;
          if (volleyball && (Date.parse(event.date) < start.getTime() || Date.parse(event.date) > now.getTime())) continue;
          const competitors=event.competitions?.[0]?.competitors || [];
          const home=competitors.find(c=>c.homeAway==='home'),away=competitors.find(c=>c.homeAway==='away');
          if (!home?.team?.id || !away?.team?.id) continue;
          const hs = volleyball ? scoreValue(home.score) : /^\d+$/.test(String(home.score)) ? Number(home.score) : NaN;
          const as = volleyball ? scoreValue(away.score) : /^\d+$/.test(String(away.score)) ? Number(away.score) : NaN;
          if (!Number.isInteger(hs) || !Number.isInteger(as) || hs < 0 || as < 0) continue;
          if (![left,right].includes(home.team.id) && ![left,right].includes(away.team.id)) continue;
          all.set(event.id,{id:event.id,date:event.date,home:home.team.id,away:away.team.id,hs,as});
        }
        const games=[...all.values()].sort((a,b)=>b.date.localeCompare(a.date));
        const summarizeTeam=(id:string)=>{
          const selected=games.filter(g=>g.home===id || g.away===id).slice(0,sample);
          const recent=selected.map(g=>{const home=g.home===id;const scored=home?g.hs:g.as,allowed=home?g.as:g.hs;return {date:g.date.slice(0,10),scored,allowed,win:scored>allowed,tie:scored===allowed};});
          const wins=recent.filter(g=>g.win).length, ties=recent.filter(g=>g.tie).length;
          const average=(key:'scored'|'allowed')=>recent.length?Math.round(recent.reduce((sum,g)=>sum+g[key],0)/recent.length*10)/10:null;
          return {games:recent.length,wins,losses:recent.length-wins-ties,ties,pointsFor:average('scored'),pointsAgainst:average('allowed'),recent};
        };
        const a=summarizeTeam(left),b=summarizeTeam(right);
        const direct=games.filter(g=>(g.home===left&&g.away===right)||(g.home===right&&g.away===left)).slice(0,sample);
        const h2h={games:direct.length,leftWins:direct.filter(g=>(g.home===left?g.hs:g.as)>(g.home===left?g.as:g.hs)).length,rightWins:direct.filter(g=>(g.home===right?g.hs:g.as)>(g.home===right?g.as:g.hs)).length,ties:direct.filter(g=>g.hs===g.as).length,meetings:direct.map(g=>({date:g.date.slice(0,10),leftScore:g.home===left?g.hs:g.as,rightScore:g.home===right?g.hs:g.as}))};
        const metricProfiles:Record<string,{unit:string;formMetrics:string[];advancedMetrics:string[]}>={
          nfl:{unit:'points',formMetrics:['pointsFor','pointsAgainst','wins','losses','ties'],advancedMetrics:['yardsPerPlay','passingYards','rushingYards','turnovers','thirdDownEfficiency']},
          ncaaf:{unit:'points',formMetrics:['pointsFor','pointsAgainst','wins','losses','ties'],advancedMetrics:['yardsPerPlay','passingYards','rushingYards','turnovers','thirdDownEfficiency']},
          nhl:{unit:'goals',formMetrics:['pointsFor','pointsAgainst','wins','losses'],advancedMetrics:['shotsOnGoal','savePercentage','powerPlayPercentage','penaltyKillPercentage']},
          mlb:{unit:'runs',formMetrics:['pointsFor','pointsAgainst','wins','losses'],advancedMetrics:['hits','earnedRunAverage','whip','onBasePercentage','bullpenEra']},
          wnba:{unit:'points',formMetrics:['pointsFor','pointsAgainst','wins','losses'],advancedMetrics:['fieldGoalPercentage','rebounds','assists','turnovers']},
          ncaav:{unit:'sets',formMetrics:['setsWon','setsLost','wins','losses'],advancedMetrics:['hittingPercentage','kills','digs','blocks']},
          ncaam:{unit:'points',formMetrics:['pointsFor','pointsAgainst','wins','losses'],advancedMetrics:['fieldGoalPercentage','rebounds','assists','turnovers','offensiveEfficiency']}
        };
        const profile=metricProfiles[league];
        if (!a.games || !b.games) return json({error:'Insufficient completed games returned by ESPN for one or both teams.'},502);
        return json({source:volleyball ? 'ESPN team schedules' : 'ESPN public scoreboard',league,fetchedAt:new Date().toISOString(),sample,left:a,right:b,h2h,metricProfile:{unit:profile.unit,available:profile.formMetrics,unavailable:profile.advancedMetrics},partial:a.games<sample||b.games<sample,note:volleyball ? 'Completed matches from ESPN team schedules. Scores are sets won.' : 'Completed games within the available date window. Public ESPN date ranges may be truncated; historical coverage is not guaranteed.'});
      } catch(e) { return json({error:e instanceof Error?e.message:'ESPN comparison unavailable'},502); }
    }
    if (url.pathname.startsWith('/api/leagues/')) {
      if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      const match = new RegExp('^/api/leagues/(nfl|nhl|mlb|wnba|ncaaf|ncaam|ncaav)/teams$').exec(url.pathname);
      if (!match) return json({ error: 'Unknown league' }, 404);
      const leagues: Record<string, string> = { nfl: 'football/nfl', nhl: 'hockey/nhl', mlb: 'baseball/mlb', wnba: 'basketball/wnba', ncaaf: 'football/college-football', ncaam: 'basketball/mens-college-basketball', ncaav: 'volleyball/womens-college-volleyball' };
      try {
        const response = await fetch('https://site.api.espn.com/apis/site/v2/sports/' + leagues[match[1]] + '/teams?limit=500', { signal: AbortSignal.timeout(12000), headers: { Accept: 'application/json' } });
        if (!response.ok) throw new Error('ESPN teams HTTP ' + response.status);
        const payload = await response.json() as { sports?: { leagues?: { teams?: { team?: { id?: string; displayName?: string; abbreviation?: string } }[] }[] }[] };
        const entries = payload.sports?.[0]?.leagues?.[0]?.teams;
        if (!Array.isArray(entries)) throw new Error('ESPN teams schema changed');
        const teams = entries.map(item => item.team).filter((team): team is { id: string; displayName: string; abbreviation?: string } => Boolean(team?.id && team.displayName))
          .map(team => ({ id: team.id, full_name: team.displayName, abbreviation: team.abbreviation || '' }));
        if (!teams.length) throw new Error('ESPN returned no teams');
        return json({ source: 'ESPN public team directory', league: match[1], fetchedAt: new Date().toISOString(), teams });
      } catch (e) { return json({ error: e instanceof Error ? e.message : 'ESPN team directory unavailable' }, 502); }
    }
    if (url.pathname === '/api/nations/scoreboard') {
      if (request.method !== 'GET') return json({error:'Method not allowed'},405);
      try { return json(await getNationsScoreboard()); }
      catch (e) { return json({error:e instanceof Error?e.message:'ESPN Nations League unavailable'},502); }
    }
    if (url.pathname.startsWith('/api/nba/')) {
      if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      if (url.pathname === '/api/nba/teams') return json({ source: 'NBA team directory', teams: NBA_TEAMS });
      try {
        if (url.pathname === '/api/nba/compare') {
          const left = Number(url.searchParams.get('left')), right = Number(url.searchParams.get('right'));
          const sample = Number(url.searchParams.get('sample') || 10);
          if (!Number.isInteger(left) || !Number.isInteger(right) || left <= 0 || right <= 0 || left === right || ![5,10,20].includes(sample)) return json({ error: 'Select two different teams and a valid sample.' }, 400);
          return json(await espnComparison(left, right, sample));
        }
        if (url.pathname === '/api/nba/games') return json({ error: 'Dated game listings are not yet implemented with ESPN.' }, 501);
      } catch (e) { return json({ message: e instanceof Error ? e.message : 'ESPN NBA provider unavailable' }, 502); }
    }
    if (url.pathname.startsWith('/api/')) return json({ error: 'Not found' }, 404);
    return env.ASSETS.fetch(request);
}
