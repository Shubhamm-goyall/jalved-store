-- COD duplicate identity is global to the storefront, not scoped to a product
-- slug. Alias product URLs must not allow the same phone/browser/IP to create
-- another order inside the protection window.
DROP INDEX IF EXISTS idx_orders_dedup_phone;
DROP INDEX IF EXISTS idx_orders_dedup_browser;
DROP INDEX IF EXISTS idx_orders_dedup_ip;

CREATE INDEX IF NOT EXISTS idx_orders_cod_phone_recent
	ON orders(phone, created_at DESC)
	WHERE payment_method='cod';

CREATE INDEX IF NOT EXISTS idx_orders_cod_browser_recent
	ON orders(browser_id, created_at DESC)
	WHERE payment_method='cod' AND browser_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_cod_ip_recent
	ON orders(ip, created_at DESC)
	WHERE payment_method='cod' AND ip IS NOT NULL;
