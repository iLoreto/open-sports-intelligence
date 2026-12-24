import type { NovigQuote, UnavailableNovigQuote } from './novig-scan.ts';
export const SNAPSHOT_TTL_MS = 10 * 60_000;
const PARTIAL_SNAPSHOT_TTL_MS = 60_000;
export const LEASE_MS = 120_000;
// R2: stop all upstream work before a lease can expire; leave room for D1 commit.
export const SCAN_DEADLINE_MS = 90_000;
export const NOVIG_SCAN_KEY = 'novig:sports:open:v1';
export const NOVIG_COOLDOWN_KEY = 'novig:public:cooldown:v1';
export const SCAN_KEY = 'kalshi:sports:open:v2';

export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<{ meta: { changes: number } }>;
}
export interface ScanDatabase { prepare(sql: string): D1Statement }
export interface CachedMarket {
  ticker: string; event: string; eventTicker?: string; espnGameId?: string; title: string; gameStatus?: 'live' | 'upcoming'; gameStartAt?: string; side: 'YES' | 'NO' | 'HOME' | 'AWAY'; askCents: number;
  yesBid: string | null; yesAsk: string | null; noAsk: string | null;
  last: string | null; volume24h: string | null; novigQuote?: NovigQuote;
}
export interface ScanSnapshot {
  source: string; provider: string; scannedAt: string;
  scheduledGames?: number; sportsEvents: number; pagesScanned: number; nestedMarkets: number;
  quotedMarkets: number; fetchedMarkets: number; partialCoverage: boolean;
  marketPagesScanned?: number; rateLimited?: boolean; retryAfterSeconds?: number; unavailableQuotes?: UnavailableNovigQuote[];
  note: string; markets: CachedMarket[];
}
interface Row { snapshot: string | null; captured_at: number | null; expires_at: number | null; lease_until: number | null }
export interface ScanOutput extends ScanSnapshot {
  min: number; max: number;
  cache: { status: 'hit' | 'miss' | 'unavailable'; ttlSeconds: number; ageSeconds: number };
}
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
function snapshotTtlMs(snapshot: ScanSnapshot): number {
  if (snapshot.provider === 'novig') return Math.max(60, snapshot.retryAfterSeconds ?? 60) * 1000;
  return snapshot.partialCoverage || snapshot.rateLimited ? PARTIAL_SNAPSHOT_TTL_MS : SNAPSHOT_TTL_MS;
}
function filter(snapshot: ScanSnapshot, min: number, max: number, status: ScanOutput['cache']['status'], now: number): ScanOutput {
  const ageSeconds = Math.max(0, Math.floor((now - Date.parse(snapshot.scannedAt)) / 1000));
  const expired = snapshot.provider === 'novig' && !snapshot.rateLimited && ageSeconds >= 60;
  return { ...snapshot, ...(expired ? {partialCoverage:true, note:'Novig quote snapshot expired; retry for fresh quotes.', quotedMarkets:0, unavailableQuotes:[]} : {}), min, max, markets: (expired ? [] : snapshot.markets).filter(m => m.askCents >= min && m.askCents <= max),
    cache: { status, ttlSeconds: snapshotTtlMs(snapshot) / 1000, ageSeconds } };
}
async function read(db: ScanDatabase, key = SCAN_KEY): Promise<Row | null> {
  return db.prepare('SELECT snapshot, captured_at, expires_at, lease_until FROM scan_cache WHERE cache_key = ?').bind(key).first<Row>();
}
// A 429 on Novig's public catalog applies conservatively across the two
// league caches. A cooldown stores no offers and cannot contaminate Kalshi.
async function novigCooldown(db: ScanDatabase, min: number, max: number, now: number): Promise<ScanOutput | null> {
  const row = await read(db, NOVIG_COOLDOWN_KEY);
  if (!row?.snapshot || (row.expires_at ?? 0) <= now) return null;
  const snapshot = JSON.parse(row.snapshot) as ScanSnapshot;
  if (snapshot.provider !== 'novig' || !snapshot.rateLimited) return null;
  return filter(snapshot, min, max, 'hit', now);
}

/** A single provider snapshot serves every price range; the SQL lease serializes concurrent Workers. */
export async function sharedScan(db: ScanDatabase, min: number, max: number, fetchSnapshot: (signal: AbortSignal) => Promise<ScanSnapshot>,
  options: { now?: () => number; wait?: (ms: number) => Promise<void>; token?: string; maxWaits?: number; scope?: string; provider?: 'kalshi' | 'novig' } = {}): Promise<ScanOutput> {
  const prefix = options.provider === 'novig' ? NOVIG_SCAN_KEY : SCAN_KEY;
  const key = options.scope ? prefix + ':' + options.scope : prefix;
  const now = options.now ?? Date.now;
  const wait = options.wait ?? sleep;
  const token = options.token ?? crypto.randomUUID();
  let initial: Row | null;
  try {
    initial = await read(db, key);
    if (options.provider === 'novig') { const cooldown = await novigCooldown(db,min,max,now()); if (cooldown) return cooldown; }
  } catch (error) {
    if (!(error instanceof Error) || !/\bno such table:\s+(?:main\.)?scan_cache\b/i.test(error.message)) throw error;
    // The binding can exist before the cache migration has been applied.
    return uncachedScan(await fetchSnapshot(AbortSignal.timeout(SCAN_DEADLINE_MS)), min, max);
  }
  if (initial?.snapshot && (initial.expires_at ?? 0) > now()) {
    return filter(JSON.parse(initial.snapshot) as ScanSnapshot, min, max, 'hit', now());
  }
  const leaseTime = now();
  const claim = await db.prepare(`INSERT INTO scan_cache (cache_key, lease_token, lease_until)
    VALUES (?, ?, ?) ON CONFLICT(cache_key) DO UPDATE SET
    lease_token = excluded.lease_token, lease_until = excluded.lease_until
    WHERE (scan_cache.lease_until IS NULL OR scan_cache.lease_until <= ?)
      AND (scan_cache.expires_at IS NULL OR scan_cache.expires_at <= ?)`)
    .bind(key, token, leaseTime + LEASE_MS, leaseTime, leaseTime).run();
  if (claim.meta.changes > 0) {
    try {
      const deadline = AbortSignal.timeout(SCAN_DEADLINE_MS);
      // Recheck after taking the league lease; a concurrent league may have
      // published a rate limit between our initial read and the claim.
      if (options.provider === 'novig') {
        const cooldown = await novigCooldown(db,min,max,now());
        if (cooldown) {
          await db.prepare('UPDATE scan_cache SET lease_token = NULL, lease_until = NULL WHERE cache_key = ? AND lease_token = ?').bind(key,token).run();
          return cooldown;
        }
      }
      const snapshot = await fetchSnapshot(deadline);
      deadline.throwIfAborted();
      const finished = now();
      if (options.provider === 'novig' && snapshot.rateLimited) {
        const cooldown: ScanSnapshot = {
          source:'Novig public API',provider:'novig',scannedAt:new Date(finished).toISOString(),
          sportsEvents:0,pagesScanned:0,nestedMarkets:0,quotedMarkets:0,fetchedMarkets:0,
          partialCoverage:true,rateLimited:true,retryAfterSeconds:snapshot.retryAfterSeconds ?? 60,
          note:snapshot.note,markets:[],unavailableQuotes:[]
        };
        await db.prepare(`INSERT INTO scan_cache(cache_key,snapshot,captured_at,expires_at) VALUES(?,?,?,?)
          ON CONFLICT(cache_key) DO UPDATE SET snapshot=excluded.snapshot,captured_at=excluded.captured_at,expires_at=excluded.expires_at
          WHERE scan_cache.expires_at IS NULL OR excluded.expires_at > scan_cache.expires_at`)
          .bind(NOVIG_COOLDOWN_KEY,JSON.stringify(cooldown),finished,finished+snapshotTtlMs(cooldown)).run();
      }
      const write = await db.prepare(`UPDATE scan_cache SET snapshot = ?, captured_at = ?, expires_at = ?,
        lease_token = NULL, lease_until = NULL WHERE cache_key = ? AND lease_token = ? AND lease_until > ?`)
        .bind(JSON.stringify(snapshot), finished, finished + snapshotTtlMs(snapshot), key, token, finished).run();
      if (write.meta.changes !== 1) throw new Error('Scan lease expired before the snapshot could be saved');
      return filter(snapshot, min, max, 'miss', finished);
    } catch (error) {
      await db.prepare('UPDATE scan_cache SET lease_token = NULL, lease_until = NULL WHERE cache_key = ? AND lease_token = ?')
        .bind(key, token).run().catch(() => undefined);
      throw error;
    }
  }
  // Other Workers are scanning. Wait for their committed result; never start a duplicate scan.
  for (let i = 0; i < (options.maxWaits ?? 40); i++) {
    await wait(500);
    const row = await read(db, key);
    if (row?.snapshot && (row.expires_at ?? 0) > now()) {
      return filter(JSON.parse(row.snapshot) as ScanSnapshot, min, max, 'hit', now());
    }
    if (!row?.lease_until || row.lease_until <= now()) break;
  }
  throw new Error('A shared scan is still running. Please retry shortly.');
}
export function uncachedScan(snapshot: ScanSnapshot, min: number, max: number): ScanOutput {
  return filter(snapshot, min, max, 'unavailable', Date.now());
}

