-- Key/value store for admin-editable config (e.g. Nimbus credentials entered
-- from the admin panel instead of wrangler secrets).
CREATE TABLE IF NOT EXISTS settings (
	key        TEXT PRIMARY KEY,
	value      TEXT,
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
