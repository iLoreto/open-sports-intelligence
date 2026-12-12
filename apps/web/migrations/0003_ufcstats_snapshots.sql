-- Operator-imported, permission-cleared UFCStats snapshots only.
-- Separate from market caches and OAuth state; no writes from MCP.
CREATE TABLE IF NOT EXISTS ufcstats_snapshots (
  kind TEXT NOT NULL CHECK (kind IN ('fighter','fight')),
  provider_id TEXT NOT NULL CHECK (length(provider_id)=16 AND provider_id NOT GLOB '*[^0-9a-f]*'),
  captured_at TEXT NOT NULL CHECK (length(captured_at)=24),
  snapshot_sha256 TEXT NOT NULL CHECK (length(snapshot_sha256)=64 AND snapshot_sha256 NOT GLOB '*[^0-9a-f]*'),
  payload TEXT NOT NULL CHECK (length(CAST(payload AS BLOB)) <= 61440),
  PRIMARY KEY (kind, provider_id, captured_at)
) WITHOUT ROWID;
