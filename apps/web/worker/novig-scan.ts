import { readLimited } from '../../sports-mcp-core/espn-service.ts';
import type { ScanSnapshot, CachedMarket } from './scan-cache.ts';

export interface ScanScoreTeam {
  homeAway?: string;
  team?: { id?: string; displayName?: string; shortDisplayName?: string; name?: string; abbreviation?: string; location?: string };
}
export interface ScanScoreGame {
  id?: string; date?: string; status?: { type?: { state?: string; completed?: boolean } };
  competitions?: { competitors?: ScanScoreTeam[] }[];
}
export type NovigLeague = 'nba' | 'nfl';
export function isNovigLeague(league: string): league is NovigLeague { return league === 'nba' || league === 'nfl'; }
const contracts = {
  nba: {league:'NBA',sport:'BASKETBALL',settlement:'NBA full-game winner (including overtime)'},
  nfl: {league:'NFL',sport:'FOOTBALL',settlement:'NFL full-game winner (including overtime; final tie pays 0.500 per outcome)'}
} as const;
export interface NovigQuote {
  league: 'NBA' | 'NFL'; marketType: 'MONEY';
  marketId: string; eventId: string; outcomeId: string; opposingOutcomeId: string; outcomeSide: 'HOME' | 'AWAY';
  bid: string | null; bidQuantity: number | null; opposingBid: string; ask: string; askQuantity: number;
  last: string | null; allTimeVolume: number | null; openInterest: number | null;
  fetchedAt: string; settlement: (typeof contracts)[NovigLeague]['settlement']; voids: 'FMV' | 'PUSH';
}
export interface UnavailableNovigQuote { eventId: string; marketId: string; outcomeId: string; reason: string }
const endpoint = 'https://api.novig.com/v3/public/';
const maxPages = 4, pageSize = 25, maxEvents = 20;
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const id = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
const qty = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
const count = (x: unknown) => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? x : null;
function price(x: unknown): number | null {
  if (typeof x !== 'string' || !/^(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?)$/.test(x)) return null;
  const milli = Math.round(Number(x) * 1000);
  return milli > 0 && milli < 1000 ? milli : null;
}
const decimal = (milli: number) => (milli / 1000).toFixed(3);
const normalize = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '');
function matches(outcome: Record<string, unknown>, competitor: ScanScoreTeam, league: NovigLeague): boolean {
  if (typeof outcome.name !== 'string' || competitor.homeAway?.toUpperCase() !== outcome.side) return false;
  const team = competitor.team;
  if (!team?.id || !team.displayName) return false;
  return [team.displayName, team.shortDisplayName, team.abbreviation, team.name, ...(league === 'nba' && team.id === '9' ? ['GSW'] : [])]
    .some(alias => !!alias && normalize(alias) === normalize(outcome.name as string));
}
class RateLimit extends Error {
  readonly seconds: number;
  constructor(retry: string | null) {
    super('Novig is temporarily rate limiting scans.');
    const n = retry && /^\d+$/.test(retry) ? Number(retry) : Math.ceil((Date.parse(retry ?? '') - Date.now()) / 1000);
    this.seconds = Number.isSafeInteger(n) && n >= 0 && n <= 2147483647 ? Math.max(60, n) : 60;
  }
}
async function publicJson(path: string, signal: AbortSignal, fetcher: typeof fetch): Promise<unknown> {
  const response = await fetcher(endpoint + path, { method: 'GET', redirect: 'error',
    headers: { Accept: 'application/json' }, signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) });
  if (response.status === 429) {
    await response.body?.cancel();
    throw new RateLimit(response.headers.get('Retry-After'));
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Novig public API HTTP ' + response.status);
  }
  return JSON.parse(await readLimited(response.body, 512 * 1024, 'Novig response exceeds payload limit'));
}

/** Only independently verified full-game winner contracts; NFL ties settle at 0.500. */
export async function fetchNovigSnapshot(games: ScanScoreGame[], nowMs: number, signal: AbortSignal, fetcher: typeof fetch, league: NovigLeague = 'nba'): Promise<ScanSnapshot> {
  const contract = contracts[league];
  let pagesScanned = 0, nestedMarkets = 0, sportsEvents = 0, incomplete = false;
  const markets: CachedMarket[] = [], unavailableQuotes: UnavailableNovigQuote[] = [];
  const result = (note: string, retryAfterSeconds?: number): ScanSnapshot => ({
    source: 'Novig public API', provider: 'novig', scannedAt: new Date(retryAfterSeconds ? Date.now() : nowMs).toISOString(),
    scheduledGames: games.length, sportsEvents, pagesScanned, nestedMarkets, quotedMarkets: markets.length,
    fetchedMarkets: nestedMarkets, partialCoverage: incomplete || sportsEvents !== games.length || unavailableQuotes.length > 0,
    ...(retryAfterSeconds ? {rateLimited: true, retryAfterSeconds} : {}), note, markets, unavailableQuotes
  });
  if (!games.length) return result('ESPN lists no live games or games starting in the next 12 hours. Novig was skipped.');
  const query = new URLSearchParams({ league: contract.league, marketType: 'MONEY', limit: String(pageSize),
    startsAfter: String(Math.min(...games.map(game => Date.parse(game.date!))) - 30 * 60000 - 1),
    startsBefore: String(Math.max(...games.map(game => Date.parse(game.date!))) + 30 * 60000 + 1) });
  const candidates: { market: Record<string, unknown>; game: ScanScoreGame; fetchedAt: string; home: Record<string, unknown>; away: Record<string, unknown> }[] = [];
  const cursors = new Set<string>(), marketIds = new Set<string>(), duplicates = new Set<string>();
  try {
    for (let i = 0; i < maxPages; i++) {
      signal.throwIfAborted();
      const page = await publicJson('catalog/markets?' + query, signal, fetcher);
      if (!object(page) || !Array.isArray(page.items) || page.items.length > pageSize) throw new Error('Unexpected Novig catalog response');
      pagesScanned++;
      const fetchedAt = new Date().toISOString();
      for (const m of page.items) {
        nestedMarkets++;
        if (!object(m) || !id(m.marketId)) { incomplete = true; continue; }
        if (marketIds.has(m.marketId)) { duplicates.add(m.marketId); incomplete = true; continue; }
        marketIds.add(m.marketId);
        if (!id(m.eventId) || m.marketType !== 'MONEY' || m.status !== 'OPEN' ||
            (m.voids !== 'FMV' && (league === 'nfl' || m.voids !== 'PUSH')) || (m.strike !== undefined && m.strike !== '0') ||
            typeof m.startsTs !== 'number' || !Number.isSafeInteger(m.startsTs) || !Array.isArray(m.outcomes) || m.outcomes.length !== 2) {
          incomplete = true; continue;
        }
        if (!m.outcomes.every(o => object(o) && id(o.outcomeId) && id(o.subjectId) && o.status === 'TBD')) { incomplete = true; continue; }
        const home = m.outcomes.find(o => o.side === 'HOME'), away = m.outcomes.find(o => o.side === 'AWAY');
        if (!home || !away || home.outcomeId === away.outcomeId || home.subjectId === away.subjectId) { incomplete = true; continue; }
        const matching = games.filter(game => {
          const teams = game.competitions?.[0]?.competitors;
          return game.id && !game.status?.type?.completed && ['pre','in'].includes(game.status?.type?.state ?? '') && teams?.length === 2 && Math.abs(Number(m.startsTs) - Date.parse(game.date!)) <= 30 * 60000 &&
            teams.some(t => matches(home, t, league)) && teams.some(t => matches(away, t, league));
        });
        if (matching.length !== 1) { incomplete = true; continue; }
        candidates.push({market:m, game:matching[0], fetchedAt, home, away});
      }
      if (page.next === null || page.next === undefined || page.next === '') break;
      if (typeof page.next !== 'string' || page.next.length > 1024 || cursors.has(page.next)) throw new Error('Invalid or repeated Novig pagination cursor');
      cursors.add(page.next); query.set('after', page.next);
      if (i === maxPages - 1) incomplete = true;
    }
    const targets = candidates.filter(c => !duplicates.has(c.market.marketId as string) &&
      candidates.filter(x => x.game.id === c.game.id || x.market.eventId === c.market.eventId).length === 1);
    if (targets.length !== candidates.length || targets.length > maxEvents) incomplete = true;
    for (const {market:m, game, fetchedAt, home, away} of targets.slice(0, maxEvents)) {
      signal.throwIfAborted();
      const event = await publicJson('catalog/events/' + m.eventId, signal, fetcher);
      const live = game.status?.type?.state === 'in';
      if (!object(event) || event.eventId !== m.eventId || event.league !== contract.league || event.sport !== contract.sport ||
          event.startsTs !== m.startsTs || event.status !== (live ? 'OPEN_INGAME' : 'OPEN_PREGAME')) { incomplete = true; continue; }
      const teams = game.competitions![0].competitors!;
      const eventName = teams.find(t=>t.homeAway==='away')?.team?.displayName+' @ '+teams.find(t=>t.homeAway==='home')?.team?.displayName;
      const bid = (o: Record<string, unknown>) => object(o.bid) && price(o.bid.price) !== null && qty(o.bid.qty) ? {milli: price(o.bid.price)!, raw:o.bid.price as string, qty:o.bid.qty} : null;
      const hb = bid(home), ab = bid(away);
      const crossed = hb && ab && hb.milli + ab.milli >= 1000;
      sportsEvents++;
      for (const [o, opposing, ownBid, otherBid] of [[home,away,hb,ab],[away,home,ab,hb]] as const) {
        const reason = crossed ? 'Crossed or locked book' : !otherBid ? 'No valid opposing bid' : null;
        if (reason || !otherBid) {
          unavailableQuotes.push({eventId:m.eventId as string,marketId:m.marketId as string,outcomeId:o.outcomeId as string,reason:reason ?? 'No ask'});
          continue;
        }
        const askMilli = 1000 - otherBid.milli;
        const team = teams.find(t=>matches(o,t,league))!.team!;
        const quote: NovigQuote = {league:contract.league,marketType:'MONEY',marketId:m.marketId as string,eventId:m.eventId as string,outcomeId:o.outcomeId as string,
          opposingOutcomeId:opposing.outcomeId as string,outcomeSide:o.side as 'HOME'|'AWAY',
          bid:ownBid?.raw ?? null,bidQuantity:ownBid?.qty ?? null,opposingBid:otherBid.raw,ask:decimal(askMilli),askQuantity:otherBid.qty,
          last:price(o.last) !== null ? o.last as string : null,allTimeVolume:count(m.volume),openInterest:count(m.openInterest),
          fetchedAt,settlement:contract.settlement,voids:m.voids as 'PUSH'|'FMV'};
        markets.push({ticker:m.marketId as string,eventTicker:m.eventId as string,espnGameId:game.id,event:eventName,
          title:team.displayName!+' wins · full game',gameStartAt:game.date,gameStatus:live?'live':'upcoming',
          side:o.side as 'HOME'|'AWAY',askCents:askMilli/10,yesBid:null,yesAsk:null,noAsk:null,last:null,volume24h:null,novigQuote:quote});
      }
    }
    signal.throwIfAborted();
    markets.sort((a,b)=>a.askCents-b.askCents || a.event.localeCompare(b.event));
    return result('Read-only Novig '+contract.league+' quotes. '+contract.settlement+'. Ask = 1 − opposing bid; fees excluded. Quotes are not model probabilities. Only NBA and NFL are verified.');
  } catch (error) {
    if (!(error instanceof RateLimit)) throw error;
    markets.length = 0; unavailableQuotes.length = 0; incomplete = true; sportsEvents = 0;
    return result(error.message, error.seconds);
  }
}
