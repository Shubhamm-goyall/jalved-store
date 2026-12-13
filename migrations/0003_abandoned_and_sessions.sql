-- Abandoned checkouts: a customer who entered contact/address details but did
-- not complete the order. Recoverable by a follow-up call.
CREATE TABLE IF NOT EXISTS abandoned_checkouts (
	id            INTEGER PRIMARY KEY AUTOINCREMENT,
	phone         TEXT NOT NULL,
	name          TEXT,
	address       TEXT,
	landmark      TEXT,
	pincode       TEXT,
	city          TEXT,
	state         TEXT,
	slug          TEXT,
	product_title TEXT,
	variant_title TEXT,
	price         REAL,
	recovered     INTEGER NOT NULL DEFAULT 0,
	created_at    TEXT NOT NULL DEFAULT (datetime('now')),
	updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_abandoned_phone ON abandoned_checkouts(phone);

-- Sessions: one row per unique visitor session (for conversion analytics).
CREATE TABLE IF NOT EXISTS sessions (
	id          INTEGER PRIMARY KEY AUTOINCREMENT,
	session_id  TEXT NOT NULL,
	created_at  TEXT NOT NULL DEFAULT (datetime('now')),
	utm_source  TEXT,
	user_agent  TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_sid ON sessions(session_id);
