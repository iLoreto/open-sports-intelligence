// Identity of normalized provider inputs, not a persisted or atomic upstream snapshot.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,canonical(v)]));
  }
  return value;
}
export async function providerSnapshotId(inputs: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(canonical(inputs)));
  const digest = await crypto.subtle.digest('SHA-256',bytes);
  return 'espn-normalized-v1:'+Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}
