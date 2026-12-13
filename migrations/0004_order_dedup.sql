-- Multi-level duplicate-order prevention (COD, same product). We store the
-- primary product slug plus the browser id and client IP so a duplicate can be
-- caught by phone OR browser OR IP, all indexed for speed at volume.
ALTER TABLE orders ADD COLUMN primary_slug TEXT;
ALTER TABLE orders ADD COLUMN browser_id TEXT;
ALTER TABLE orders ADD COLUMN ip TEXT;

-- Backfill primary_slug for existing rows from the items JSON.
UPDATE orders SET primary_slug = json_extract(items_json, '$[0].slug') WHERE primary_slug IS NULL;

CREATE INDEX IF NOT EXISTS idx_orders_dedup_phone ON orders(primary_slug, phone);
CREATE INDEX IF NOT EXISTS idx_orders_dedup_browser ON orders(primary_slug, browser_id);
CREATE INDEX IF NOT EXISTS idx_orders_dedup_ip ON orders(primary_slug, ip);
