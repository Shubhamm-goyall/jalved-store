-- Admin Studio's own writable database. The production store DB is never
-- written by Studio; notes, and the audit trail of every action, live here.

CREATE TABLE IF NOT EXISTS audit_log (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	at         TEXT NOT NULL DEFAULT (datetime('now')),
	actor_role TEXT NOT NULL,
	action     TEXT NOT NULL,
	target     TEXT,
	detail     TEXT,
	ok         INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(at DESC);

CREATE TABLE IF NOT EXISTS order_notes (
	id           INTEGER PRIMARY KEY AUTOINCREMENT,
	order_number TEXT NOT NULL,
	note         TEXT NOT NULL,
	actor_role   TEXT NOT NULL,
	created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notes_order ON order_notes(order_number, created_at DESC);
