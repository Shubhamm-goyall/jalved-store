CREATE TABLE IF NOT EXISTS recovery_updates (
	lead_key   TEXT PRIMARY KEY,
	method     TEXT NOT NULL,
	status     TEXT NOT NULL DEFAULT 'open',
	note       TEXT,
	actor_role TEXT NOT NULL,
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_recovery_status ON recovery_updates(status, updated_at DESC);
