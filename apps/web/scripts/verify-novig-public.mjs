// Read-only contract probe for #174. No production route, API keys, or trading calls.
import { pathToFileURL } from 'node:url';

const hosts = { production: 'https://api.novig.com', paper: 'https://api.paper.novig.com' };
const maxBytes = 256 * 1024;
const limit = 5;
const maxPages = 3;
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
      (page.next != null && (typeof page.next !== 'string' || !page.next.length || page.next.length > 2048))) {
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

export async function probeNovig({ environment = 'production', fetcher = fetch } = {}) {
  if (!Object.hasOwn(hosts, environment)) throw new Error('Unsupported environment');
  const url = new URL('/v3/public/catalog/markets', hosts[environment]);
  // Start with the known public catalog query; follow only provider-issued opaque
  // cursors on the same fixed host. An unquoted first page is not an API failure.
  url.searchParams.set('limit', String(limit));
  const endpoint = url.toString();
  const cursors = new Set();
  let markets = 0, quoteFields = 0, pages = 0, hasNextPage = false;
  const deadline = AbortSignal.timeout(45000);
  for (let i = 0; i < maxPages; i++) {
    const response = await fetcher(url.toString(), {
      method: 'GET', headers: { Accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.any([deadline, AbortSignal.timeout(15000)])
    });
    if (response.status !== 200) { await response.body?.cancel(); throw new Error('Novig HTTP ' + response.status); }
    if (!/^application\/(?:json|[\w.+-]+\+json)(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel();
      throw new Error('Expected JSON content type');
    }
    const page = await readBounded(response);
    const result = inspectMarketPage(page);
    markets += result.markets;
    quoteFields += result.quoteFields;
    pages++;
    hasNextPage = result.hasNextPage;
    if (quoteFields > 0) return { environment, endpoint, status: 200,
      retrievedAt: new Date().toISOString(), markets, quoteFields, hasNextPage, pages };
    if (!hasNextPage) break;
    if (cursors.has(page.next)) throw new Error('Repeated catalog cursor');
    cursors.add(page.next);
    url.searchParams.set('after', page.next);
  }
  throw new Error('No quoted markets in bounded sample; price availability unverified (' +
    pages + ' pages, ' + markets + ' markets)');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await probeNovig({ environment: process.argv[2] ?? 'production' })));
  } catch (error) {
    console.error('Novig public contract verification failed:', error instanceof Error ? error.message : 'unknown error');
    process.exitCode = 1;
  }
}
