-- Prevent first-time AWB/order resolution from scanning the entire orders table.
-- This index receives at most one entry per Nimbus-pushed order, not per event.
CREATE INDEX IF NOT EXISTS idx_orders_nimbus_id
	ON orders(nimbus_id)
	WHERE nimbus_id IS NOT NULL AND nimbus_id <> '';
