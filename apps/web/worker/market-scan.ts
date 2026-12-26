import { fetchNovigSnapshot, isNovigLeague, type ScanScoreGame, type ScanScoreTeam } from './novig-scan.ts';
import { espnDeepDiveSports } from './matchup-analysis.ts';
import { sharedScan, uncachedScan, SCAN_DEADLINE_MS, type ScanSnapshot, type ScanDatabase } from './scan-cache.ts';
import { recordProvider } from './diagnostics.ts';

export const scanLeagues = ['nba', 'nfl', 'nhl', 'mlb', 'wnba', 'ncaaf', 'ncaam', 'ncaav', 'epl', 'laliga', 'seriea', 'champions'] as const;
type ScanLeague = (typeof scanLeagues)[number];
const soccerSeries = { epl:'KXEPLGAME', laliga:'KXLALIGAGAME', seriea:'KXSERIEAGAME', champions:'KXUCLGAME' } as const;
const isSoccerLeague = (league: ScanLeague): league is keyof typeof soccerSeries => Object.hasOwn(soccerSeries,league);
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
class KalshiRateLimitError extends Error {
  retryAfterSeconds: number;

  constructor(retryAfter: string | null) {
    super('Kalshi is temporarily rate limiting scans. Please retry shortly.');
    const seconds = retryAfter && /^\d+$/.test(retryAfter)
      ? Number(retryAfter)
      : Math.ceil((Date.parse(retryAfter ?? '') - Date.now()) / 1000);
    this.retryAfterSeconds = Number.isFinite(seconds) ? Math.max(0, seconds) : 1;
  }
}

/** Shared manual scanner. API and authenticated MCP use the same provider, matching, cache and quote contract. */
export async function scanMarketQuotes(params: URLSearchParams, signal: AbortSignal, db?: ScanDatabase, fetcher: typeof fetch = fetch, requestId:string|null=null): Promise<Response> {
  const started=Date.now();
  const provider = params.get('provider') || 'kalshi';
  if (provider !== 'kalshi' && provider !== 'novig') return json({ error: 'Unsupported provider' }, 400);
  const min = Number(params.get('min') ?? '55');
  const max = Number(params.get('max') ?? '70');
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max > 99 || min > max)
    return json({ error: 'Specify a valid price range from 1 to 99 cents, minimum not exceeding maximum.' }, 400);
  const selectedLeague = ((params.get('league') || 'nba').toLowerCase()) as ScanLeague;
  if (!scanLeagues.includes(selectedLeague)) return json({ error: 'Unsupported league filter' }, 400);
  if (provider === 'novig' && !isNovigLeague(selectedLeague)) return json({error:'Novig is currently verified for NBA and NFL full-game winner markets only.'},501);
  const inferLeague = (event: string, title: string, ticker: string): ScanLeague | null => {
    for (const [league,series] of Object.entries(soccerSeries)) if (ticker.startsWith(series+'-')) return league as ScanLeague;
    const text = (event + ' ' + title + ' ' + ticker).toLowerCase();
    if (/kxncaawv/.test(text)) return 'ncaav';
    if (/kxwnba|\bwnba\b/.test(text)) return 'wnba';
    if (/kxncaaf|\bncaaf\b|college football/.test(text)) return 'ncaaf';
    if (/kxncaam|\bncaam\b|mens college basketball|men\'s college basketball|ncaa basketball|college basketball/.test(text)) return 'ncaam';
    if (/kxnfl|\bnfl\b|super bowl|pro football/.test(text)) return 'nfl';
    if (/kxnhl|\bnhl\b|stanley cup|hockey/.test(text)) return 'nhl';
    if (/kxmlb|\bmlb\b|world series|baseball/.test(text)) return 'mlb';
    if (/kxnba|\bnba\b|celtics|76ers|lakers|warriors|knicks|bulls|bucks|heat|nets|suns|mavericks|spurs|raptors|cavaliers|nuggets|timberwolves|pelicans|thunder|magic|grizzlies|hawks|hornets|pistons|pacers|rockets|clippers|trail blazers|wizards|jazz|kings|\bbos\b|\bphi\b|boston pro basketball|philadelphia pro basketball/.test(text)) return 'nba';
    if (/wins by over\s+\d+(?:\.\d+)?\s+points/.test(text) && /\b(boston|philadelphia|new york|miami|phoenix|orlando|oklahoma city|san antonio|toronto|utah|washington|chicago|cleveland|dallas|denver|detroit|houston|indiana|memphis|minnesota|new orleans|portland|sacramento|los angeles|milwaukee|atlanta|charlotte)\b/.test(text)) return 'nba';
    return null;
  };
  const leagueLabel = (league: ScanLeague): string => league.toUpperCase();
  try {
    const fetchSnapshot = async (scanSignal: AbortSignal): Promise<ScanSnapshot> => {
    // On-demand only. A single D1 snapshot is shared across users and price ranges.
    const endpoint = 'https://external-api.kalshi.com/trade-api/v2';
    type Quote = { ticker?: string; title?: string; yes_sub_title?: string; rules_primary?: string; rules_secondary?: string; status?: string; yes_bid_dollars?: string; yes_ask_dollars?: string; no_ask_dollars?: string; last_price_dollars?: string; volume_24h_fp?: string };
    type Event = { event_ticker?: string; series_ticker?: string; title?: string; category?: string; markets?: Quote[] };
    const markets: ScanSnapshot['markets'] = [];
    let pagesScanned = 0; let sportsEvents = 0; let nestedMarkets = 0; let quotedMarkets = 0;
    let rateLimited = false; let incomplete = false;
    const sports: { event: Event; game: ScoreGame }[] = [];
    let marketPagesScanned = 0;
    let retriedRateLimit = false;
    const fetchJson = async <T>(path: string): Promise<T> => {
      const fetchPage = () => fetcher(endpoint + path, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.any([scanSignal, AbortSignal.timeout(13000)])
      });
      let response = await fetchPage();
      if (response.status === 429) {
        const error = new KalshiRateLimitError(response.headers.get('Retry-After'));
        await response.body?.cancel();
        // Give transient throttling one retry within the manual scan's time budget.
        if (retriedRateLimit || error.retryAfterSeconds > 2) throw error;
        retriedRateLimit = true;
        await new Promise<void>(resolve => setTimeout(resolve, error.retryAfterSeconds * 1000));
        scanSignal.throwIfAborted();
        response = await fetchPage();
        if (response.status === 429) {
          await response.body?.cancel();
          throw new KalshiRateLimitError(response.headers.get('Retry-After'));
        }
      }
      if (!response.ok) throw new Error('Kalshi HTTP ' + response.status);
      return response.json() as Promise<T>;
    };
    // Use the authoritative scoreboard to limit discovery to the next 12 hours,
    // while retaining games already in progress. Never infer LIVE from kickoff alone.
    type ScoreTeam = ScanScoreTeam;
    type ScoreGame = ScanScoreGame;
    const gameSeries: Record<ScanLeague, string> = {
      nba: 'KXNBAGAME', nfl: 'KXNFLGAME', nhl: 'KXNHLGAME', mlb: 'KXMLBGAME',
      wnba: 'KXWNBAGAME', ncaaf: 'KXNCAAFGAME', ncaam: 'KXNCAAMBGAME', ncaav: 'KXNCAAWVMATCH', ...soccerSeries
    };
    const nowMs = Date.now();
    const twelveHours = 12 * 60 * 60 * 1000;
    const day = (offset: number) => new Date(nowMs + offset * 86400000).toISOString().slice(0, 10).replace(/-/g, '');
    const scoreboard = await Promise.all([-1, 0, 1].map(async offset => {
      const response = await fetcher('https://site.api.espn.com/apis/site/v2/sports/' +
        espnDeepDiveSports[selectedLeague] + '/scoreboard?dates=' + day(offset) + '&limit=200' +
          (selectedLeague === 'ncaam' ? '&groups=50' : selectedLeague === 'ncaaf' ? '&groups=80' : ''), {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.any([scanSignal, AbortSignal.timeout(13000)])
        });
      if (!response.ok) throw new Error('ESPN scoreboard HTTP ' + response.status);
      const payload = await response.json() as { events?: ScoreGame[] };
      if (!Array.isArray(payload.events)) throw new Error('Unexpected ESPN scoreboard response');
      return payload.events;
    }));
    const normalize = (value: string) => value.toLowerCase().trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/\bst\.?$/, 'state').replace(/^st\.?\s+/, 'saint ')
      .replace(/\bse\s+/, 'southeastern ').replace(/[^a-z0-9]/g, '');
    const gameKey = (game: ScoreGame) => game.id || (game.date || '') + ':' +
      (game.competitions?.[0]?.competitors || []).map(({ team }) => normalize(team?.displayName || '')).sort().join(':');
    const eligibleGames = new Map<string, ScoreGame>();
    for (const game of scoreboard.flat()) {
      const start = Date.parse(game.date || '');
      const state = game.status?.type?.state;
      if (!Number.isFinite(start) || game.status?.type?.completed) continue;
      if (state === 'in' || (state === 'pre' && start >= nowMs && start <= nowMs + twelveHours)) {
        eligibleGames.set(gameKey(game), game);
      }
    }
    if (provider === 'novig' && isNovigLeague(selectedLeague)) return fetchNovigSnapshot([...eligibleGames.values()], nowMs, scanSignal, fetcher, selectedLeague);
    type Milestone = { start_date?: string; primary_event_tickers?: string[] };
    type EventPage = { events?: Event[]; milestones?: Milestone[]; cursor?: string };
    const matchesTeam = (name: string, { team }: ScoreTeam): boolean => {
      const full = team?.displayName || '';
      if (isSoccerLeague(selectedLeague)) {
        // Exact normalized aliases only, including provider naming differences
        // confirmed against ESPN club IDs and Kalshi's regulation-time match pages.
        const explicit: Record<string,string[]> = { '363':['CFC'], '93':['Bilbao','Athletic Bilbao'], '244':['Real Betis Seville','RBB'] };
        return [full,team?.location,team?.name,team?.shortDisplayName,team?.abbreviation,...(explicit[team?.id??'']??[])]
          .some(alias=>!!alias&&normalize(alias)===name);
      }
      const city = full.split(' ').slice(0, -1).join(' ');
      return [full, city, team?.location, team?.name, team?.shortDisplayName, team?.abbreviation]
        .some(alias => alias && (normalize(alias) === name || (alias.length >= 4 && name.includes(normalize(alias)))));
    };
    const seriesTicker = gameSeries[selectedLeague];
    const matchups = new Map<string, Map<string, ScoreGame>>();
    if (eligibleGames.size > 0) {
      // Resolve IDs from the league's game series. The discovery response carries no quotes.
      const query = new URLSearchParams({
        series_ticker: seriesTicker, status: 'open', limit: '200', with_milestones: 'true',
        min_close_ts: String(Math.floor((nowMs - 86400000) / 1000))
      });
      for (let pageNumber = 0; pageNumber < 4; pageNumber++) {
        const page = await fetchJson<EventPage>('/events?' + query);
        if (!Array.isArray(page.events)) throw new Error('Unexpected Kalshi events response');
        pagesScanned++;
        const starts = new Map<string, number>();
        for (const milestone of page.milestones ?? []) {
          const start = Date.parse(milestone.start_date || '');
          if (!Number.isFinite(start)) continue;
          for (const ticker of milestone.primary_event_tickers ?? []) starts.set(ticker, start);
        }
        for (const event of page.events) {
          const ticker = event.event_ticker;
          if (!ticker?.startsWith(seriesTicker + '-')) continue;
          const start = starts.get(ticker);
          const sides = (event.title || '').split(/\s+(?:at|vs\.?|versus|v)\s+|\s*@\s*/i).map(normalize);
          if (start === undefined || sides.length !== 2 || sides.some(side => !side)) continue;
          const matches = [...eligibleGames.values()].filter(game => {
            const teams = game.competitions?.[0]?.competitors || [];
            if (teams.length !== 2 || Math.abs(start - Date.parse(game.date || '')) > 90 * 60_000) return false;
            return (matchesTeam(sides[0], teams[0]) && matchesTeam(sides[1], teams[1])) ||
              (matchesTeam(sides[0], teams[1]) && matchesTeam(sides[1], teams[0]));
          });
          if (matches.length !== 1) continue;
          const game = matches[0];
          const key = gameKey(game);
          const candidates = matchups.get(key) ?? new Map<string, ScoreGame>();
          candidates.set(ticker, game);
          matchups.set(key, candidates);
        }
        if (!page.cursor) break;
        if (page.cursor === query.get('cursor')) throw new Error('Kalshi event pagination cursor repeated');
        query.set('cursor', page.cursor);
        if (pageNumber === 3) incomplete = true;
      }
    }
    const targets = new Map<string, ScoreGame>();
    for (const candidates of matchups.values()) {
      if (candidates.size !== 1) continue;
      for (const [ticker, game] of candidates) targets.set(ticker, game);
    }
    const tickers = [...targets.keys()];
    if (tickers.length !== eligibleGames.size) incomplete = true;
    // Include quotes only for exact event IDs on the ESPN slate.
    for (let offset = 0; offset < tickers.length; offset += 20) {
      const batch = new Set(tickers.slice(offset, offset + 20));
      const query = new URLSearchParams({ tickers: [...batch].join(','), with_nested_markets: 'true', limit: '200' });
      const page = await fetchJson<EventPage>('/events?' + query).catch(error => {
        if (!(error instanceof KalshiRateLimitError) || nestedMarkets === 0) throw error;
        rateLimited = true;
        return null;
      });
      if (!page) break;
      if (!Array.isArray(page.events)) throw new Error('Unexpected Kalshi quote response');
      marketPagesScanned++;
      for (const event of page.events) {
        const ticker = event.event_ticker;
        if (!ticker || !batch.delete(ticker) || !Array.isArray(event.markets)) continue;
        sports.push({ event, game: targets.get(ticker)! });
        sportsEvents++;
        nestedMarkets += event.markets.length;
      }
      if (page.cursor || batch.size > 0) incomplete = true;
    }
    const seen = new Set<string>();
    const isPlainTeamSide = (title: string): boolean => {
      const titleText = title.toLowerCase().trim();
      if (!/^yes\s+[a-z .'-]+$/.test(titleText) && !/^no\s+[a-z .'-]+$/.test(titleText)) return false;
      if (/\b(over|under|spread|total|handicap|points?|yards?|rebounds?|assists?|shots?|goals?|by over|by under)\b/.test(titleText)) return false;
      return true;
    };
    const isMoneylineMarket = (event: string, title: string, ticker: string): boolean => {
      const text = (event + ' ' + title).toLowerCase();
      if (text.includes(',')) return false;
      if (/\b(over|under|spread|total|handicap|alternate line|alt line)\b/.test(text)) return false;
      if (/\b(points?|yards?|rebounds?|assists?|shots?|goals?)\b/.test(text) && /\b(over|under|more|less|at least|to record|by over|by under)\b/.test(text)) return false;
      if (/(?:^|\s)[+-]\d+(?:\.\d+)?(?:\s|$)/.test(text)) return false;
      if (/\b(retire(?:ment)?|career|debut|host|champion|championship|playoff drought|qualifier|qualifiers|before(?:\s+the)?\s+\d{4}|through(?:\s+the)?\s+\d{4}|season)\b/.test(text)) return false;
      const matchContext = /\b(at|vs|versus|v)\b/.test(text) || /@/.test(text) || /\b(match|game)\b/.test(text);
      const winnerSignal = /\bwin(?:s|ner)?\b|\bto win\b|\bmoneyline\b|\byes\b/.test(text);
      const simpleTeamSide = isPlainTeamSide(title);
      const tickerSignal = /(?:^|[-_])ml(?:$|[-_])/i.test(ticker);
      return (matchContext && (winnerSignal || simpleTeamSide)) || tickerSignal;
    };
    const isLeagueOutcomeContract = (event: string, title: string, ticker: string): boolean => {
      const text = (event + ' ' + title).toLowerCase();
      const titleText = title.toLowerCase().trim();
      if (text.includes(',')) return false;
      if (/\b(over|under|spread|total|handicap|alternate line|alt line|points?|yards?|rebounds?|assists?|shots?|goals?)\b/.test(text)) return false;
      if (/(?:^|\s)[+-]\d+(?:\.\d+)?(?:\s|$)/.test(text)) return false;
      if (/\b(retire(?:ment)?|career|debut|host|champion|championship|playoff drought|qualifier|qualifiers|before\s+the\s+\d{4}|through\s+the\s+\d{4}|season)\b/.test(text)) return false;
      const gameContext = /\b(at|vs|versus|v)\b/.test(text) || /@/.test(text) || /\b(match|game)\b/.test(text);
      const explicitMl = /(?:^|[-_])ml(?:$|[-_])/i.test(ticker);
      return (gameContext && isPlainTeamSide(titleText)) || explicitMl;
    };
    const addMarket = (market: Quote, kalshiEvent: Event, game: ScoreGame, mode: 'strict' | 'fallback' = 'strict') => {
      if (!market.ticker || (market.status && !['open', 'active'].includes(market.status))) return;
      const event = kalshiEvent.title || kalshiEvent.event_ticker!;
      let title = market.title || market.ticker;
      if (isSoccerLeague(selectedLeague)) {
        if (mode !== 'strict' || !market.ticker.startsWith((kalshiEvent.event_ticker??'')+'-')) return;
        // Only explicit regulation-time winner/draw contracts. Never equate
        // NO for one side with another side winning (a draw is possible).
        const rules = (market.rules_primary??'')+' '+(market.rules_secondary??'');
        if (!/90\s+minutes/i.test(rules)||!/stoppage\s+time/i.test(rules)||
            !/(?:does not include|excluding|excludes|not including)\s+extra time\s+(?:or|and)\s+penalt/i.test(rules)) {
          incomplete = true; return;
        }
        if (/\b(advance|advance[sd]|qualify|qualifie[sd]|over|under|handicap|spread|total|both teams|by more|by at least)\b/i.test(title)) return;
        const label = (market.yes_sub_title || title.replace(/^Will\s+/i,'').replace(/\s+wins?\??$/i,'')).trim();
        const normalized = normalize(label);
        const teams = game.competitions?.[0]?.competitors??[];
        const matches = teams.filter(t=>matchesTeam(normalized,t));
        if (/^(tie|draw|gameendsinatie|gameendsinadraw)$/.test(normalized)) title = 'Draw · regulation time';
        else if(matches.length===1) title = (matches[0].team?.displayName||label)+' wins · regulation time';
        else {incomplete=true;return;}
      } else if (mode === 'strict' ? !isMoneylineMarket(event, title, market.ticker) : !isLeagueOutcomeContract(event, title, market.ticker)) return;
      if (seen.has(market.ticker)) return;
      seen.add(market.ticker);
      const quotes = [['YES', market.yes_ask_dollars], ['NO', market.no_ask_dollars]] as const;
      for (const [side, ask] of quotes) {
        if (typeof ask !== 'string' || !/^\d+(?:\.\d+)?$/.test(ask)) continue;
        if (isSoccerLeague(selectedLeague) && (!Number.isFinite(Number(ask)) || Number(ask)<=0 || Number(ask)>=1)) continue;
        quotedMarkets++;
        const cents = Math.round(Number(ask) * 100);
        markets.push({ ticker: market.ticker, event, eventTicker: kalshiEvent.event_ticker, espnGameId: game.id, gameStartAt: game.date,
          gameStatus: game.status?.type?.state === 'in' ? 'live' : 'upcoming',
          title, side, askCents: cents,
          yesBid: market.yes_bid_dollars ?? null, yesAsk: market.yes_ask_dollars ?? null,
          noAsk: market.no_ask_dollars ?? null, last: market.last_price_dollars ?? null,
          volume24h: market.volume_24h_fp ?? null });
      }
    };
    for (const mode of ['strict', 'fallback'] as const) {
      for (const { event, game } of sports) {
        for (const market of event.markets ?? []) addMarket(market, event, game, mode);
      }
    }
    scanSignal.throwIfAborted();
    markets.sort((a, b) => a.askCents - b.askCents || a.event.localeCompare(b.event));
    const modeNote = rateLimited ? 'Kalshi rate limited the scan. Only quotes fetched before the limit are included.' :
      eligibleGames.size === 0 ? 'ESPN lists no live games or games starting in the next 12 hours.' :
      'Kalshi quotes were requested only for matched ESPN games.';
    return { source: 'Kalshi public API', provider, scannedAt: new Date().toISOString(),
      scheduledGames: eligibleGames.size, sportsEvents, pagesScanned, nestedMarkets, quotedMarkets,
      fetchedMarkets: nestedMarkets, marketPagesScanned, rateLimited, markets, partialCoverage: incomplete || rateLimited,
      note: modeNote };
    };
    const result = db
      ? await sharedScan(db, min, max, fetchSnapshot, { scope: selectedLeague, provider })
      : uncachedScan(await fetchSnapshot(AbortSignal.any([signal, AbortSignal.timeout(SCAN_DEADLINE_MS)])), min, max);
    recordProvider(requestId,provider,'market_scan',result.rateLimited?'rate_limited':'ok',started,{
      cache:result.cache.status,ageSeconds:result.cache.ageSeconds,snapshotAt:result.scannedAt,
      partial:result.partialCoverage,httpStatus:provider==='novig'&&result.rateLimited?503:200});
    if (provider === 'novig') {
      if (result.rateLimited) {
        const remaining = Math.max(1, (result.retryAfterSeconds ?? 60) - result.cache.ageSeconds);
        const response = json({ ...result, error: result.note, retryAfterSeconds: remaining }, 503);
        response.headers.set('Retry-After', String(remaining));
        return response;
      }
      return json(result);
    }
    const leagueFiltered = result.markets.filter((market) => inferLeague(market.event, market.title, market.ticker) === selectedLeague);
    return json({ ...result, markets: leagueFiltered, note: result.note + ' League filter: ' + leagueLabel(selectedLeague) + '.' });
  } catch (e) {
    if (e instanceof KalshiRateLimitError) {
      recordProvider(requestId,provider,'market_scan','rate_limited',started,{httpStatus:503});
      const response = json({ error: e.message, rateLimited: true }, 503);
      response.headers.set('Retry-After', String(e.retryAfterSeconds));
      return response;
    }
    recordProvider(requestId,provider,'market_scan','service_or_provider_error',started,{httpStatus:502});
    return json({ error: e instanceof Error ? e.message : provider === 'novig' ? 'Novig feed unavailable' : 'Kalshi feed unavailable' }, 502);
  }

}

