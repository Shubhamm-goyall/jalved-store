-- Successful browser CAPI events no longer enter the ledger. Restrict the
-- retry index to the rare failed rows so durable Purchase state transitions do
-- not rewrite an unnecessary status index on every step.
DROP INDEX IF EXISTS idx_meta_events_retry;

CREATE INDEX IF NOT EXISTS idx_meta_events_retry_failed
	ON meta_events(updated_at)
	WHERE status='failed';
