CREATE TABLE IF NOT EXISTS nimbus_accounts (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	api_key_ciphertext TEXT NOT NULL,
	pickup_warehouse_id TEXT,
	rto_warehouse_id TEXT,
	webhook_secret_ciphertext TEXT,
	is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
	is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
	created_at TEXT NOT NULL DEFAULT (datetime('now')),
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_nimbus_accounts_one_default
	ON nimbus_accounts(is_default)
	WHERE is_default = 1;

CREATE TABLE IF NOT EXISTS nimbus_product_routes (
	product_slug TEXT PRIMARY KEY,
	nimbus_account_id TEXT NOT NULL REFERENCES nimbus_accounts(id) ON DELETE RESTRICT,
	created_at TEXT NOT NULL DEFAULT (datetime('now')),
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_nimbus_product_routes_account
	ON nimbus_product_routes(nimbus_account_id);

CREATE TABLE IF NOT EXISTS owner_audit_log (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	actor TEXT NOT NULL,
	action TEXT NOT NULL,
	target TEXT,
	detail TEXT,
	ok INTEGER NOT NULL DEFAULT 1 CHECK (ok IN (0, 1)),
	created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_owner_audit_created
	ON owner_audit_log(created_at DESC);

ALTER TABLE orders ADD COLUMN nimbus_account_id TEXT REFERENCES nimbus_accounts(id);
CREATE INDEX IF NOT EXISTS idx_orders_nimbus_account
	ON orders(nimbus_account_id);
