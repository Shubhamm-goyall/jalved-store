-- Durable Meta Conversions API delivery ledger. The event payload contains
-- already-normalized/hashed matching data; it never contains the CAPI token.
CREATE TABLE IF NOT EXISTS meta_events (
	event_id TEXT PRIMARY KEY,
	event_name TEXT NOT NULL,
	payload_json TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'pending',
	attempts INTEGER NOT NULL DEFAULT 0,
	last_error TEXT,
	meta_trace_id TEXT,
	created_at TEXT NOT NULL DEFAULT (datetime('now')),
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_meta_events_retry
	ON meta_events(status, updated_at);
