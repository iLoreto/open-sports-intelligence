#!/usr/bin/env node
// #139: diagnostic only. Fixed ESPN candidate routes, no credentials,
// no redirects or provider reference traversal, no production integration.
import { pathToFileURL } from 'node:url';

const athleteId = '2504169'; // Charles Oliveira; verified from UFC 335 scoreboard
const common = 'https://site.web.api.espn.com/apis/common/v3/sports/mma/ufc/athletes/' + athleteId;
const core = 'https://sports.core.api.espn.com/v2/sports/mma/leagues/ufc/athletes/' + athleteId;
const candidates = [
  { name: 'common athlete', url: common },
  { name: 'common stats', url: common + '/stats' },
  { name: 'common gamelog', url: common + '/gamelog' },
  { name: 'core athlete', url: core },
];
const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const cap = 512 * 1024;
export async function probe(candidate, fetcher = fetch) {
  const fetchedAt = new Date().toISOString();
  const result = { name: candidate.name, source: candidate.url, fetchedAt };
  try {
    const res = await fetcher(candidate.url, { headers: { Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(12000) });
    if (!res.ok) return { ...result, httpStatus: res.status, status: 'http-error' };
    if (!res.body) return { ...result, httpStatus: res.status, status: 'missing-body' };
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0, body = '';
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > cap) {
          await reader.cancel();
          return { ...result, httpStatus: res.status, status: 'oversize' };
        }
        body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
    } finally { reader.releaseLock(); }
    let data;
    try { data = JSON.parse(body); } catch { return { ...result, httpStatus: res.status, status: 'invalid-json' }; }
    if (!isObject(data) || data.error || data.errors) return { ...result, httpStatus: res.status, status: 'unexpected-schema' };
    const athlete = isObject(data.athlete) ? data.athlete : data;
    const returnedId = typeof athlete.id === 'string' || typeof athlete.id === 'number' ? String(athlete.id) : null;
    const returnedName = typeof athlete.fullName === 'string' ? athlete.fullName : typeof athlete.displayName === 'string' ? athlete.displayName : null;
    return { ...result, httpStatus: res.status, status: 'candidate-json', bytes,
      identity: returnedId === athleteId ? 'matches' : returnedId === null ? 'not-reported' : 'mismatch',
      returnedId, returnedName, keys: Object.keys(data).slice(0, 40),
      athleteKeys: Object.keys(athlete).slice(0, 40),
      // Shape hints only, never infer usable semantics or coverage from a key.
      arrayLengths: Object.fromEntries(Object.entries(data).filter(([,v]) => Array.isArray(v)).slice(0, 20).map(([k,v]) => [k,v.length])),
      note: 'Candidate response only; identity, units, history and permitted usage require review.' };
  } catch (err) {
    return { ...result, status: err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout' : 'unavailable' };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const results = [];
  for (const candidate of candidates) {
    const result = await probe(candidate);
    results.push(result);
    console.log(JSON.stringify(result));
  }
  console.log(JSON.stringify({ attempted: results.length, candidateJson: results.filter(r=>r.status==='candidate-json').length,
    note: 'Discovery only; no candidate is accepted for production based on this output.' }));
}
