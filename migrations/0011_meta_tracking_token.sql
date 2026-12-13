-- Sequential order numbers are intentionally human-friendly, so they are not
-- sufficient authorization for the order-backed Purchase payload.
ALTER TABLE orders ADD COLUMN meta_tracking_token TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_meta_tracking_token
	ON orders(meta_tracking_token)
	WHERE meta_tracking_token IS NOT NULL;
