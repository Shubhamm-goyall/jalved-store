-- Preserve COD and prepaid checkout captures independently for the same phone.
-- Existing rows predate payment-intent capture and remain in the legacy
-- `unknown` bucket so they can still be recovered by callers.
ALTER TABLE abandoned_checkouts ADD COLUMN checkout_mode TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE abandoned_checkouts ADD COLUMN browser_id TEXT;
ALTER TABLE abandoned_checkouts ADD COLUMN ip TEXT;
ALTER TABLE abandoned_checkouts ADD COLUMN user_agent TEXT;

DROP INDEX IF EXISTS idx_abandoned_phone;
CREATE UNIQUE INDEX IF NOT EXISTS idx_abandoned_phone_mode
	ON abandoned_checkouts(phone, checkout_mode);

-- These date predicates are used on every Admin Studio range query. Keeping
-- them indexed prevents whole-table scans as sessions and recoveries grow.
CREATE INDEX IF NOT EXISTS idx_sessions_created_at ON sessions(created_at);
CREATE INDEX IF NOT EXISTS idx_abandoned_recovery_date
	ON abandoned_checkouts(recovered, updated_at);
CREATE INDEX IF NOT EXISTS idx_pending_payments_created_at
	ON pending_payments(created_at);

-- A tiny, provider-level lease enforces Nominatim's application-wide maximum
-- of one upstream request per second. It is touched only on cache misses.
CREATE TABLE IF NOT EXISTS external_api_throttle (
	provider        TEXT PRIMARY KEY,
	last_request_ms INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO external_api_throttle (provider, last_request_ms)
	VALUES ('nominatim', 0);

-- The previous cache was populated by a different postal provider. Clear the
-- small legacy cache once so every subsequent row is verified by Nominatim.
DELETE FROM pincodes;
