-- A Worker may stop after claiming a delivery but before storing Meta's
-- response. Keep the retry index limited to the rare recoverable states while
-- allowing those stale `sending` rows to be reclaimed with the same event ID.
DROP INDEX IF EXISTS idx_meta_events_retry_failed;

CREATE INDEX IF NOT EXISTS idx_meta_events_retry_recoverable
	ON meta_events(status, updated_at)
	WHERE status IN ('failed', 'sending');
