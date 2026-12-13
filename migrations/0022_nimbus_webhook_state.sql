-- Bounded Nimbus webhook state. We intentionally do not store an event log:
-- one order row holds the latest status/AWB, so storage cannot grow per event.
ALTER TABLE orders ADD COLUMN nimbus_awb TEXT;
ALTER TABLE orders ADD COLUMN nimbus_event_at TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_nimbus_awb
	ON orders(nimbus_awb)
	WHERE nimbus_awb IS NOT NULL AND nimbus_awb <> '';
