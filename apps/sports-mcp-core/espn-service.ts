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
export async function readLimited(stream: ReadableStream<Uint8Array> | null, max: number, limitMessage = 'Payload exceeds size limit'): Promise<string> {
  if (!stream) return '';
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let size = 0, text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel(); throw new Error(limitMessage); }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally { reader.releaseLock(); }
}

// One low-level provider fetch for the gateway, web, and dedicated sport adapters.
const allowedHosts = new Set(['site.api.espn.com','site.web.api.espn.com','sports.core.api.espn.com']);
export class EspnResponseError extends Error {
  readonly kind: 'http' | 'schema';
  constructor(kind: 'http' | 'schema', message: string) {
    super(message);
    this.kind = kind;
  }
}

// Preserve the existing per-caller contracts until #118 defines a common payload policy.
// Profiles are selected by internal adapters, never by caller tool arguments.
export async function fetchEspnJson(url: string, fetcher: typeof fetch, profile: 'gateway' | 'dedicated'): Promise<Record<string, unknown>> {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !allowedHosts.has(u.hostname) || u.port || u.username || u.password)
    throw new Error('Provider not allowed');
  const dedicated = profile === 'dedicated';
  const response = await fetcher(url, {
    headers: { Accept: 'application/json' },
    redirect: dedicated ? 'error' : 'manual',
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new EspnResponseError('http', 'ESPN HTTP ' + response.status);
  if (dedicated && !response.body) throw new Error('Missing response body');
  const data: unknown = JSON.parse(await readLimited(response.body, dedicated ? 1024 * 1024 : 512 * 1024,
    dedicated ? 'Payload exceeds limit' : 'Payload exceeds size limit'));
  if (!isObject(data) || data.error || data.errors) throw new EspnResponseError('schema', 'Unexpected ESPN payload');
  return data;
}

export type EspnResult =
  | { ok: true; value: { source: string; fetchedAt: string; coverage: string; data: Record<string, unknown> } }
  | { ok: false; value: { error: string; source?: string; fetchedAt?: string } };

export async function readEspn(name: string, args: Record<string, unknown>, fetcher: typeof fetch = fetch): Promise<EspnResult> {
  const fail = (error: string): EspnResult => ({ ok: false, value: { error } });
  if (typeof args.league !== 'string' || !Object.hasOwn(portalLeagues, args.league)) return fail('Unsupported league');
  if (args.league === 'nations' && name !== 'get_scoreboard') return fail('Unsupported league');
  const path = portalLeagues[args.league];
  const base = 'https://site.api.espn.com/apis/site/v2/sports/' + path;
  let url: string;
  switch (name) {
    case 'get_scoreboard': case 'get_schedule':
      if (!validDate(args.date)) return fail('Invalid YYYYMMDD date');
      url = base + '/scoreboard?dates=' + args.date + '&limit=100'; break;
    case 'get_game_stats':
      if (!numericId(args.eventId)) return fail('Invalid event ID');
      url = base + '/summary?event=' + args.eventId; break;
    case 'get_team_stats':
      if (!numericId(args.teamId)) return fail('Invalid team ID');
      url = base + '/teams/' + args.teamId; break;
    case 'get_injuries': url = base + '/injuries'; break;
    case 'get_standings': url = 'https://site.api.espn.com/apis/v2/sports/' + path + '/standings'; break;
    default: return fail('Unsupported operation');
  }
  // Preserve established MCP bounds and redirect policy across these migrated callers.
  const fetchedAt = new Date().toISOString();
  const providerFail = (error: string): EspnResult => ({ ok: false, value: { error, source: url, fetchedAt } });
  try {
    const data = await fetchEspnJson(url, fetcher, 'gateway');
    if ((name === 'get_scoreboard' || name === 'get_schedule') && !Array.isArray(data.events))
      return providerFail('ESPN scoreboard schema missing events');
    return { ok: true, value: { source: url, fetchedAt, coverage: 'Provider-reported; completeness not guaranteed. Empty events do not prove no matches.', data } };
  } catch (error) {
    if (error instanceof EspnResponseError)
      return providerFail(error.kind === 'http' ? error.message : 'Unexpected ESPN response');
    return providerFail('ESPN unavailable, invalid JSON, or response exceeds size limit');
  }
}
