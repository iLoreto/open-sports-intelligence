// Read-only contract probe for #174. No production route, API keys, or trading calls.
import { pathToFileURL } from 'node:url';

const hosts = { production: 'https://api.novig.com', paper: 'https://api.paper.novig.com' };
const maxBytes = 256 * 1024;
const limit = 5;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const validPrice = v => typeof v === 'string' && /^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(v) && Number.isFinite(Number(v));

async function readBounded(response) {
  if (!response.body) throw new Error('Missing response body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, raw = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new Error('Response exceeds 256 KiB');
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  try { return JSON.parse(raw); } catch { throw new Error('Invalid JSON'); }
}

export function inspectMarketPage(page) {
  if (!object(page) || !Array.isArray(page.items) || page.items.length > limit ||
      (page.next != null && (typeof page.next !== 'string' || !page.next.length))) {
    throw new Error('Invalid catalog page');
  }
  let quotes = 0;
  const markets = new Set();
  for (const market of page.items) {
    if (!object(market) || !uuid.test(market.marketId ?? '') ||
        !uuid.test(market.eventId ?? '') || typeof market.marketType !== 'string' ||
        !market.marketType || typeof market.status !== 'string' || !market.status ||
        !Number.isSafeInteger(market.startsTs) || market.startsTs <= 0 ||
        !Array.isArray(market.outcomes) || market.outcomes.length < 2 ||
        markets.has(market.marketId)) throw new Error('Invalid market identity or structure');
    markets.add(market.marketId);
    const outcomes = new Set();
    for (const outcome of market.outcomes) {
      if (!object(outcome) || !uuid.test(outcome.outcomeId ?? '') ||
          typeof outcome.name !== 'string' || !outcome.name.trim() ||
          outcomes.has(outcome.outcomeId)) throw new Error('Invalid outcome identity');
      outcomes.add(outcome.outcomeId);
      if (outcome.last != null) {
        if (!validPrice(outcome.last)) throw new Error('Invalid last price');
        quotes++;
      }
      if (outcome.bid != null) {
        if (!object(outcome.bid) || !validPrice(outcome.bid.price) ||
            !Number.isSafeInteger(outcome.bid.qty) || outcome.bid.qty <= 0) {
          throw new Error('Invalid bid');
        }
        quotes++;
      }
    }
  }
  return { markets: page.items.length, quoteFields: quotes, hasNextPage: page.next != null };
}

// A targeted proof is separate from the general connectivity probe. Only the
// fixed production public API is used, even if the generic probe supports paper.
const nflPageLimit = 5;
const nflMaxEventReads = 2;
const hour = 60 * 60 * 1000;
async function nflJson(path, fetcher) {
  const url = new URL(path, hosts.production);
  const response = await fetcher(url.toString(), {
    method: 'GET', headers: { Accept: 'application/json' },
    redirect: 'error', signal: AbortSignal.timeout(15000)
  });
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Novig NFL HTTP ' + response.status);
  }
  if (!/^application\/(?:json|[\w.+-]+\+json)(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Expected NFL JSON content type');
  }
  return readBounded(response);
}
const isTradePrice = v => typeof v === 'string' && /^0\.\d{1,3}$/.test(v) && Number(v) > 0;
const boundedText = v => typeof v === 'string' ? v.slice(0, 160) : null;
function cleanOutcome(outcome) {
  return { outcomeId: outcome.outcomeId, name: boundedText(outcome.name),
    side: boundedText(outcome.side), status: boundedText(outcome.status),
    subjectId: uuid.test(outcome.subjectId ?? '') ? outcome.subjectId : null,
    last: validPrice(outcome.last) ? outcome.last : null,
    bid: object(outcome.bid) && validPrice(outcome.bid.price) ? { price: outcome.bid.price, qty: outcome.bid.qty } : null };
}
function validNflMarket(market) {
  if (market.marketType !== 'MONEY' || market.status !== 'OPEN' || market.voids !== 'FMV' ||
      (market.strike != null && market.strike !== '0') || market.outcomes.length !== 2) return false;
  const [a,b] = market.outcomes;
  return new Set([a.side,b.side]).size === 2 && [a.side,b.side].every(side => side === 'HOME' || side === 'AWAY') &&
    [a,b].every(o => o.status === 'TBD' && uuid.test(o.subjectId ?? '') && object(o.bid) &&
      isTradePrice(o.bid.price) && Number.isSafeInteger(o.bid.qty) && o.bid.qty > 0) &&
    a.subjectId !== b.subjectId && Number(a.bid.price) + Number(b.bid.price) < 1;
}
/** Bounded real NFL contract evidence only. No scanner output or trading. */
export async function probeNflContract({ fetcher = fetch, now = Date.now() } = {}) {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid observation time');
  const startsAfter = now - 24 * hour, startsBefore = now + 7 * 24 * hour;
  const query = new URLSearchParams({ league: 'NFL', marketType: 'MONEY', limit: String(nflPageLimit),
    startsAfter: String(startsAfter), startsBefore: String(startsBefore) });
  const page = await nflJson('/v3/public/catalog/markets?' + query, fetcher);
  const summary = inspectMarketPage(page);
  const candidates = page.items.filter(m => m.startsTs > startsAfter && m.startsTs < startsBefore);
  // Record only known public fields, including unexpected market/settlement
  // tags. A zero-page or unverified sample must never be mistaken for approval.
  const observations = candidates.map(m => ({
    marketId:m.marketId,eventId:m.eventId,marketType:boundedText(m.marketType),status:boundedText(m.status),
    startsTs:m.startsTs,voids:boundedText(m.voids),strike:boundedText(m.strike),description:boundedText(m.description),
    outcomes:m.outcomes.map(cleanOutcome)
  }));
  const samples = [];
  const events = new Set();
  for (const market of candidates) {
    if (!validNflMarket(market) || events.has(market.eventId)) continue;
    if (events.size >= nflMaxEventReads) break;
    events.add(market.eventId);
    const event = await nflJson('/v3/public/catalog/events/' + market.eventId, fetcher);
    if (!object(event) || event.eventId !== market.eventId || event.league !== 'NFL' || event.sport !== 'FOOTBALL' ||
        event.startsTs !== market.startsTs || !['OPEN_PREGAME','OPEN_INGAME'].includes(event.status)) {
      throw new Error('NFL market event identity, league, sport, start or status mismatch');
    }
    samples.push({market:observations.find(o=>o.marketId===market.marketId),event:{
      eventId:event.eventId,league:event.league,sport:event.sport,status:event.status,startsTs:event.startsTs,
      description:boundedText(event.description)
    }});
  }
  return {environment:'production',league:'NFL',retrievedAt:new Date().toISOString(),
    startsAfter,startsBefore,...summary,eventReads:events.size,observations,samples,
    verifiedShape:samples.length>0,
    note:'Bounded CI evidence only; verify ESPN identity, NFL settlement, and deployed Worker separately before enabling.'};
}

export async function probeNovig({ environment = 'production', fetcher = fetch } = {}) {
  if (!Object.hasOwn(hosts, environment)) throw new Error('Unsupported environment');
  const url = new URL('/v3/public/catalog/markets', hosts[environment]);
  // Unfiltered small page: no guessed league or event status values.
  url.searchParams.set('limit', String(limit));
  const response = await fetcher(url.toString(), {
    method: 'GET', headers: { Accept: 'application/json' },
    redirect: 'error', signal: AbortSignal.timeout(15000)
  });
  if (response.status !== 200) throw new Error('Novig HTTP ' + response.status);
  if (!/^application\/(?:json|[\w.+-]+\+json)(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    throw new Error('Expected JSON content type');
  }
  const result = inspectMarketPage(await readBounded(response));
  if (!result.markets || !result.quoteFields) throw new Error('No quoted markets in bounded sample; price availability unverified');
  return { environment, endpoint: url.toString(), status: response.status,
    retrievedAt: new Date().toISOString(), ...result };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const environment = process.argv[2] ?? 'production';
    const league = process.argv[3];
    if (league === undefined) console.log(JSON.stringify(await probeNovig({ environment })));
    else if (environment === 'production' && league === 'NFL') {
      const evidence = await probeNflContract();
      console.log(JSON.stringify(evidence));
      // In the off-season or without a complete book, preserve a truthful
      // evidence result without calling an empty catalog a transport outage.
      if (!evidence.verifiedShape) console.warn('NFL contract shape NOT VERIFIED; do not enable NFL scanning.');
    } else throw new Error('Only the production NFL contract proof is supported');
  } catch (error) {
    console.error('Novig public contract verification failed:', error instanceof Error ? error.message : 'unknown error');
    process.exitCode = 1;
  }
}

