import type { ScanDatabase } from '../web/worker/scan-cache.ts';

const ID = /^[a-f0-9]{16}$/;
const HASH = /^[a-f0-9]{64}$/;
const VERSION = 'ufcstats-offline-v1';
const MAX = 61440;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const iso = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const name = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 160 && !/[\x00-\x1f\x7f]/.test(v);
const career: Record<string,string> = {
  significantStrikesLandedPerMinute:'per_minute', significantStrikesAbsorbedPerMinute:'per_minute',
  significantStrikeAccuracy:'percent', significantStrikeDefense:'percent', takedownsPer15Minutes:'per_15_minutes',
  takedownAccuracy:'percent', takedownDefense:'percent', submissionAttemptsPer15Minutes:'per_15_minutes'
};
const fight: Record<string,string> = {
  significantStrikes:'landed_attempted', totalStrikes:'landed_attempted', takedowns:'landed_attempted',
  headSignificantStrikes:'landed_attempted', bodySignificantStrikes:'landed_attempted', legSignificantStrikes:'landed_attempted',
  distanceSignificantStrikes:'landed_attempted', clinchSignificantStrikes:'landed_attempted', groundSignificantStrikes:'landed_attempted',
  knockdowns:'count', submissionAttempts:'count', reversals:'count', significantStrikeAccuracy:'percent',
  takedownAccuracy:'percent', controlTime:'seconds'
};
function metrics(v: unknown, allowed: Record<string,string>, complete = false): boolean {
  if (!object(v) || !Object.keys(v).length || (complete && Object.keys(v).length !== Object.keys(allowed).length)) return false;
  for (const [key,m] of Object.entries(v)) {
    if (!Object.hasOwn(allowed,key) || !object(m) || Object.keys(m).length!==4 ||
        typeof m.display !== 'string' || m.display.length > 128 || m.unit !== allowed[key]) return false;
    if (m.value === null) {
      if (!['not_reported','invalid_display'].includes(String(m.missingReason))) return false;
    } else {
      if (m.missingReason !== null) return false;
      if (m.unit === 'landed_attempted') {
        const p=m.value;
        if (!object(p) || Object.keys(p).length!==2 || !Number.isSafeInteger(p.landed) || !Number.isSafeInteger(p.attempted) ||
            Number(p.landed)<0 || Number(p.attempted)<Number(p.landed) || Number(p.attempted)>999999) return false;
      } else if (typeof m.value !== 'number' || !Number.isFinite(m.value) || m.value<0 || m.value>999999 ||
        (m.unit==='percent' && m.value>100) || (['count','seconds'].includes(String(m.unit)) && !Number.isSafeInteger(m.value))) return false;
    }
  }
  return true;
}
export function validateUfcStatsSnapshot(p: unknown, kind: string, id: string, at: string, hash: string): p is Record<string,unknown> {
  if (!object(p) || p.type!==kind || p.id!==id || p.capturedAt!==at || p.sha256!==hash ||
      p.source!=='https://ufcstats.com/'+kind+'-details/'+id || (p.normalizationVersion!==VERSION && !(kind==='fighter'&&p.normalizationVersion==='ufcstats-browser-v1')) ||
      typeof p.importedAt!=='string' || !Number.isFinite(Date.parse(p.importedAt)) || Date.parse(p.importedAt)<Date.parse(at)) return false;
  const common=['type','id','capturedAt','sha256','source','importedAt','normalizationVersion'];
  if (kind==='fighter') {
    if (Object.keys(p).some(k=>![...common,'fullName','recordDisplay','profileFields','normalizedMetrics'].includes(k))) return false;
    return name(p.fullName) && (p.recordDisplay===null || name(p.recordDisplay)) && object(p.profileFields) &&
      Object.keys(p.profileFields).length<=50 && Object.entries(p.profileFields).every(([k,v])=>name(k)&&typeof v==='string'&&v.length<=160) &&
      metrics(p.normalizedMetrics,career,true);
  }
  if (Object.keys(p).some(k=>![...common,'fighters','resultFields','normalizedStatistics','statisticsAvailable'].includes(k)) ||
      !Array.isArray(p.fighters) || p.fighters.length!==2 ||
      !p.fighters.every(f=>object(f)&&Object.keys(f).length===3&&typeof f.id==='string'&&ID.test(f.id)&&name(f.name)&&(f.status===null||typeof f.status==='string'&&f.status.length<=40)) ||
      p.fighters[0].id===p.fighters[1].id || p.fighters[0].name===p.fighters[1].name ||
      !Array.isArray(p.resultFields) || p.resultFields.length>24 || !p.resultFields.every(s=>typeof s==='string'&&s.length<=500) ||
      typeof p.statisticsAvailable!=='boolean' || !object(p.normalizedStatistics)) return false;
  const {rows,rejectedRows}=p.normalizedStatistics;
  if (Object.keys(p.normalizedStatistics).length!==2 || !Array.isArray(rows)||rows.length>80||!Array.isArray(rejectedRows)||rejectedRows.length>80) return false;
  const coord=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0&&Number(v)<1000;
  const ids=new Map(p.fighters.map(f=>[f.id,f.name]));
  return rows.every(r=>object(r)&&Object.keys(r).length===5&&coord(r.table)&&coord(r.row)&&
    (r.scope==='round'?Number.isInteger(r.round)&&Number(r.round)>=1&&Number(r.round)<=5:['unclassified','total'].includes(String(r.scope))&&r.round===null)&&
    Array.isArray(r.fighters)&&r.fighters.length===2&&r.fighters[0]?.id!==r.fighters[1]?.id&&
    r.fighters.every(f=>object(f)&&Object.keys(f).length===3&&ids.has(f.id)&&ids.get(f.id)===f.name&&metrics(f.metrics,fight))) &&
    rejectedRows.every(r=>object(r)&&Object.keys(r).every(k=>['table','row','reason'].includes(k))&&
      (r.table===undefined||coord(r.table))&&(r.row===undefined||coord(r.row))&&
      ['ambiguous_fighter_names','unrecognized_headers','fighter_identity_mismatch','ambiguous_or_no_metrics'].includes(String(r.reason)));
}
export type UFCStatsStorage = { DB?: Pick<ScanDatabase,'prepare'>; UFCSTATS_SNAPSHOT_ACCESS?: string };
export async function readUfcStatsSnapshot(args: Record<string,unknown>, env: UFCStatsStorage, now=Date.now()) {
  const fail = (error: string) => ({ok:false,value:{error,provider:'UFCStats',live:false}});
  const {kind,providerId,cutoff}=args;
  if (Object.keys(args).length!==3 || (kind!=='fighter'&&kind!=='fight') ||
      typeof providerId!=='string'||!ID.test(providerId)||!iso(cutoff)||Date.parse(cutoff)>now) return fail('Invalid UFCStats snapshot arguments');
  if (env.UFCSTATS_SNAPSHOT_ACCESS!=='enabled'||!env.DB) return fail('UFCStats snapshot access disabled or storage unavailable');
  try {
    // Strict exclusive capture cutoff; never substitute another fighter/provider.
    const row=await env.DB.prepare('SELECT captured_at, snapshot_sha256, payload FROM ufcstats_snapshots WHERE kind = ? AND provider_id = ? AND captured_at < ? ORDER BY captured_at DESC LIMIT 1')
      .bind(kind,providerId,cutoff).first<{captured_at:string;snapshot_sha256:string;payload:string}>();
    if (!row) return fail('No UFCStats snapshot before cutoff');
    if (!iso(row.captured_at)||row.captured_at>=cutoff||typeof row.snapshot_sha256!=='string'||!HASH.test(row.snapshot_sha256)||
        typeof row.payload!=='string'||new TextEncoder().encode(row.payload).length>MAX) return fail('Invalid UFCStats stored snapshot');
    const p:unknown=JSON.parse(row.payload);
    if (!validateUfcStatsSnapshot(p,kind,providerId,row.captured_at,row.snapshot_sha256)) return fail('Invalid UFCStats stored snapshot');
    return {ok:true,value:{provider:'UFCStats',live:false,cutoff,servedAt:new Date(now).toISOString(),
      ageSeconds:Math.floor((now-Date.parse(row.captured_at))/1000),
      coverage:p.normalizationVersion==='ufcstats-browser-v1'?'Automatically captured UFCStats profile; SHA-256 identifies structured browser evidence, not raw HTML. Not a live feed, full fight history or forecast.':'Operator-imported capture; not a live feed, verified full career history, or forecast. Capture time is operator supplied. Do not aggregate unclassified rows.',
      data:p}};
  } catch {return fail('UFCStats snapshot storage unavailable or invalid response');}
}

// Fixed, idempotent internal schema initialization; never accepts caller SQL.
// This must match migration 0003; CI compares the two.
export const UFCSTATS_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS ufcstats_snapshots (
  kind TEXT NOT NULL CHECK (kind IN ('fighter','fight')),
  provider_id TEXT NOT NULL CHECK (length(provider_id)=16 AND provider_id NOT GLOB '*[^0-9a-f]*'),
  captured_at TEXT NOT NULL CHECK (length(captured_at)=24),
  snapshot_sha256 TEXT NOT NULL CHECK (length(snapshot_sha256)=64 AND snapshot_sha256 NOT GLOB '*[^0-9a-f]*'),
  payload TEXT NOT NULL CHECK (length(CAST(payload AS BLOB)) <= 61440),
  PRIMARY KEY (kind, provider_id, captured_at)
) WITHOUT ROWID;`;

const schemaQuery = "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ufcstats_snapshots'";
const canonicalSchema = (s:string) => s.trim().replace(/\s+/g,' ').replace(/^CREATE TABLE IF NOT EXISTS /i,'CREATE TABLE ').replace(/;$/,'');
export type UFCStatsSchemaStatus = 'ready'|'missing'|'mismatch'|'unavailable';
export async function ufcStatsSchemaStatus(env:UFCStatsStorage):Promise<UFCStatsSchemaStatus> {
  if (!env.DB) return 'unavailable';
  try {
    const row = await env.DB.prepare(schemaQuery).first<{sql:string}>();
    if (!row) return 'missing';
    return typeof row.sql==='string' && canonicalSchema(row.sql)===canonicalSchema(UFCSTATS_SCHEMA_SQL) ? 'ready' : 'mismatch';
  } catch { return 'unavailable'; }
}
// Called solely during the already owner-authenticated MCP initialize handshake,
// after approval/deployment of this fixed migration. No tool or public endpoint
// accepts SQL or performs a write. Existing tables are never altered/replaced.
export async function initializeUfcStatsSchema(env:UFCStatsStorage):Promise<UFCStatsSchemaStatus> {
  const before = await ufcStatsSchemaStatus(env);
  if (before !== 'missing' || !env.DB) return before;
  try {
    await env.DB.prepare(UFCSTATS_SCHEMA_SQL).run();
    return await ufcStatsSchemaStatus(env);
  } catch { return 'unavailable'; }
}
