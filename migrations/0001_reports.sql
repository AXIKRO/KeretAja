-- Community reports (Cloudflare D1, binding REPORTS_DB). Rows are inserted and expired, never updated.
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  client_hash TEXT NOT NULL,
  display_author TEXT NOT NULL,
  line_id TEXT NOT NULL,
  station_id TEXT NOT NULL,
  category TEXT NOT NULL,
  delay_min INTEGER NOT NULL,
  note TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reports_created ON reports (created_at);
CREATE INDEX IF NOT EXISTS reports_client_line ON reports (client_hash, line_id, created_at);

-- The primary key is what limits each client to one vote per report.
CREATE TABLE IF NOT EXISTS report_votes (
  report_id TEXT NOT NULL,
  client_hash TEXT NOT NULL,
  vote_type TEXT NOT NULL CHECK (vote_type IN ('CONFIRM', 'RESOLVED')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (report_id, client_hash)
);

-- Holds the generated salt for address hashing when the REPORTS_SALT secret is not set.
CREATE TABLE IF NOT EXISTS report_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
