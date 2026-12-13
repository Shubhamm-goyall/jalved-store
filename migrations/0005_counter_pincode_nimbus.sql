-- Sequential order numbers (JS00001, JS00002, …) via an atomic counter.
CREATE TABLE IF NOT EXISTS counters (
	name  TEXT PRIMARY KEY,
	value INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO counters (name, value) VALUES ('order', 0);

-- Server-side PIN code cache so repeat lookups are instant (no external call).
CREATE TABLE IF NOT EXISTS pincodes (
	pin        TEXT PRIMARY KEY,
	city       TEXT,
	state      TEXT,
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Nimbus push status per order (Option A: create on Nimbus immediately).
ALTER TABLE orders ADD COLUMN nimbus_status TEXT;
ALTER TABLE orders ADD COLUMN nimbus_id TEXT;
