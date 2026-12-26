import { espnScoreValue as scoreValue, type EspnScore } from './espn-score.ts';
type Team = { id: number; full_name: string };
type Game = { id: number; date: string; status: string; home_team: Team; visitor_team: Team; home_team_score: number; visitor_team_score: number };
export const NBA_TEAMS: Team[] = [{"id":1,"full_name":"Atlanta Hawks"},{"id":2,"full_name":"Boston Celtics"},{"id":3,"full_name":"Brooklyn Nets"},{"id":4,"full_name":"Charlotte Hornets"},{"id":5,"full_name":"Chicago Bulls"},{"id":6,"full_name":"Cleveland Cavaliers"},{"id":7,"full_name":"Dallas Mavericks"},{"id":8,"full_name":"Denver Nuggets"},{"id":9,"full_name":"Detroit Pistons"},{"id":10,"full_name":"Golden State Warriors"},{"id":11,"full_name":"Houston Rockets"},{"id":12,"full_name":"Indiana Pacers"},{"id":13,"full_name":"LA Clippers"},{"id":14,"full_name":"Los Angeles Lakers"},{"id":15,"full_name":"Memphis Grizzlies"},{"id":16,"full_name":"Miami Heat"},{"id":17,"full_name":"Milwaukee Bucks"},{"id":18,"full_name":"Minnesota Timberwolves"},{"id":19,"full_name":"New Orleans Pelicans"},{"id":20,"full_name":"New York Knicks"},{"id":21,"full_name":"Oklahoma City Thunder"},{"id":22,"full_name":"Orlando Magic"},{"id":23,"full_name":"Philadelphia 76ers"},{"id":24,"full_name":"Phoenix Suns"},{"id":25,"full_name":"Portland Trail Blazers"},{"id":26,"full_name":"Sacramento Kings"},{"id":27,"full_name":"San Antonio Spurs"},{"id":28,"full_name":"Toronto Raptors"},{"id":29,"full_name":"Utah Jazz"},{"id":30,"full_name":"Washington Wizards"}];
export const NBA_ABBREVIATIONS = ['ATL','BOS','BKN','CHA','CHI','CLE','DAL','DEN','DET','GS','HOU','IND','LAC','LAL','MEM','MIA','MIL','MIN','NO','NY','OKC','ORL','PHI','PHX','POR','SAC','SA','TOR','UTAH','WSH'];
export async function espnComparison(left: number, right: number, sample: number, fetcher: typeof fetch = fetch) {
  // ESPN scoreboard rejects large date-range requests (HTTP 400). Query each
  // selected team's season schedule instead, using ESPN's own NBA team IDs.
  const currentYear = new Date().getUTCFullYear();
  type EspnCompetitor = { homeAway?: string; score?: EspnScore; team?: { id?: string; abbreviation?: string } };
  type EspnEvent = { id?: string; date?: string; status?: { type?: { completed?: boolean } }; competitions?: { status?: { type?: { completed?: boolean } }; competitors?: EspnCompetitor[] }[] };
  const appTeamToEspnPath = (id: number): string | null => {
    if (!Number.isInteger(id) || id < 1 || id > NBA_ABBREVIATIONS.length) return null;
    return NBA_ABBREVIATIONS[id - 1].toLowerCase();
  };
  const teamPaths = [left, right].map(appTeamToEspnPath).filter((path): path is string => Boolean(path));
  if (teamPaths.length !== 2) throw new Error('Unsupported NBA team ID');
  // ESPN labels NBA seasons by ending year. In September through December
  // the upcoming/current season has next calendar year's label.
  const firstSeason = currentYear + (new Date().getUTCMonth() >= 8 ? 1 : 0);
  const seasons = [firstSeason, firstSeason - 1, firstSeason - 2];
  async function loadSchedule(path: string, season: number) {
    const endpoint = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/' + path + '/schedule?season=' + season;
    const get = () => fetcher(endpoint, { signal: AbortSignal.timeout(8000), headers: { Accept: 'application/json' } });
    let response = await get();
    // One bounded retry for transient origin/gateway failures; no retry for 4xx.
    if ([500, 502, 503, 504, 520, 521, 522, 523, 524].includes(response.status)) {
      await response.body?.cancel();
      await new Promise(resolve => setTimeout(resolve, 250));
      response = await get();
    }
    if (!response.ok) throw new Error('ESPN NBA team schedule HTTP ' + response.status + ' (' + path + ', season ' + season + ')');
    const payload = await response.json() as { events?: EspnEvent[] };
    if (!Array.isArray(payload.events)) throw new Error('ESPN NBA schedule response missing events');
    return payload;
  }
  const ids = new Map<string, number>();
  NBA_ABBREVIATIONS.forEach((abbr, i) => ids.set(abbr, i + 1));
  // Normalize ESPN abbreviations to the app's stable NBA team IDs.
  ids.set('GSW', 10); ids.set('NOP', 19); ids.set('NYK', 20); ids.set('OKC', 21);
  ids.set('SAS', 27); ids.set('UTA', 29); ids.set('WAS', 30);
  const games = new Map<string, Game>();
  for (const season of seasons) {
    // Drain both requests (including bounded retries) before returning a
    // failure. Promise.all rejects early and leaves the sibling retry running.
    const settled = await Promise.allSettled(teamPaths.map(path => loadSchedule(path, season)));
    const pages = settled.map(page => {
      if (page.status === 'rejected') throw page.reason;
      return page.value;
    });
    for (const page of pages) for (const event of page.events || []) {
      const completed = event.status?.type?.completed ?? event.competitions?.[0]?.status?.type?.completed;
      if (!event.id || !event.date || !completed) continue;
      const competitors = event.competitions?.[0]?.competitors || [];
      const home = competitors.find(c => c.homeAway === 'home'), away = competitors.find(c => c.homeAway === 'away');
      if (!home || !away) continue;
      const homeByAbbreviation = ids.get(home.team?.abbreviation || '');
      const awayByAbbreviation = ids.get(away.team?.abbreviation || '');
      const homeById = Number(home.team?.id);
      const awayById = Number(away.team?.id);
      const homeId = homeByAbbreviation || (Number.isInteger(homeById) && homeById >= 1 && homeById <= 30 ? homeById : undefined);
      const awayId = awayByAbbreviation || (Number.isInteger(awayById) && awayById >= 1 && awayById <= 30 ? awayById : undefined);
      const hs = scoreValue(home.score), as = scoreValue(away.score);
      if (!homeId || !awayId || !Number.isFinite(hs) || !Number.isFinite(as)) continue;
      if (homeId !== left && awayId !== left && homeId !== right && awayId !== right) continue;
      games.set(event.id, { id: Number(event.id), date: event.date.slice(0, 10), status: 'Final', home_team: { id: homeId, full_name: '' }, visitor_team: { id: awayId, full_name: '' }, home_team_score: hs, visitor_team_score: as });
    }
    const collected = [...games.values()];
    if (summarize(collected, left, sample).games >= sample && summarize(collected, right, sample).games >= sample) break;
  }
  const all = [...games.values()];
  const a = summarize(all, left, sample), b = summarize(all, right, sample);
  if (!a.games || !b.games) throw new Error('ESPN returned no completed games for one or both selected teams.');
  return { source: 'ESPN NBA scoreboard', fetchedAt: new Date().toISOString(), sample, left: a, right: b, partial: a.games < sample || b.games < sample, note: 'Completed NBA games from ESPN team schedules across recent seasons; available sample sizes may be smaller than requested. No injury or player statistics included.' };
}
function summarize(games: Game[], id: number, sample: number) {
  const played = games.filter(g => (g.home_team.id === id || g.visitor_team.id === id) && (g.status === 'Final' || g.status.startsWith('Final')) && Number.isFinite(g.home_team_score) && Number.isFinite(g.visitor_team_score))
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, sample);
  const rows = played.map(g => { const home = g.home_team.id === id; const scored = home ? g.home_team_score : g.visitor_team_score; const allowed = home ? g.visitor_team_score : g.home_team_score; return { scored, allowed, win: scored > allowed, date: g.date }; });
  const avg = (field: 'scored' | 'allowed') => rows.length ? Math.round(rows.reduce((sum, r) => sum + r[field], 0) / rows.length * 10) / 10 : null;
  return { games: rows.length, wins: rows.filter(r => r.win).length, losses: rows.filter(r => !r.win).length, pointsFor: avg('scored'), pointsAgainst: avg('allowed'), recent: rows };
}
