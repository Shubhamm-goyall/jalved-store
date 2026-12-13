-- Per-product reporting timezone. Lives in the Studio database because the
-- production store database is read-only from here.
--
-- A fixed UTC offset is stored rather than an IANA zone name on purpose: the
-- Workers runtime ships trimmed ICU, so Intl with a timeZone throws at the
-- edge, and SQLite's date() only accepts fixed modifiers anyway.
CREATE TABLE IF NOT EXISTS product_timezones (
	slug           TEXT PRIMARY KEY,
	offset_minutes INTEGER NOT NULL,
	label          TEXT NOT NULL,
	actor_role     TEXT,
	updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
