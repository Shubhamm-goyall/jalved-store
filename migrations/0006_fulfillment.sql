-- Fulfillment status per order, updated by the Nimbus webhook/API so the
-- dashboard can compute delivery % and cancellation % (overall and per product).
-- Values: pending | confirmed | in_transit | delivered | cancelled | rto
ALTER TABLE orders ADD COLUMN fulfillment_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE orders ADD COLUMN fulfillment_updated_at TEXT;

CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
CREATE INDEX IF NOT EXISTS idx_orders_slug ON orders(primary_slug);
CREATE INDEX IF NOT EXISTS idx_orders_fulfillment ON orders(fulfillment_status);
