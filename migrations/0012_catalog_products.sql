-- Admin-created storefront catalog entries. The original source-controlled
-- catalog remains the immutable fallback; this table stores only products
-- created through the audited Admin Studio product workflow.
CREATE TABLE IF NOT EXISTS catalog_products (
	slug TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	description_html TEXT NOT NULL DEFAULT '',
	vendor TEXT NOT NULL DEFAULT 'JalVed Store',
	tags_json TEXT NOT NULL DEFAULT '[]',
	images_json TEXT NOT NULL,
	variants_json TEXT NOT NULL,
	published INTEGER NOT NULL DEFAULT 1 CHECK (published IN (0, 1)),
	created_at TEXT NOT NULL DEFAULT (datetime('now')),
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_catalog_products_published
	ON catalog_products(published, created_at DESC);
