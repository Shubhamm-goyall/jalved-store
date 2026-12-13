-- Full product-page editor: private drafts, safe structured page settings and
-- immutable live revisions. Existing catalog rows keep their current output.
ALTER TABLE catalog_products ADD COLUMN page_json TEXT NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS catalog_product_drafts (
	slug TEXT PRIMARY KEY,
	draft_json TEXT NOT NULL,
	base_updated_at TEXT,
	created_at TEXT NOT NULL DEFAULT (datetime('now')),
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS catalog_product_revisions (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	slug TEXT NOT NULL,
	snapshot_json TEXT NOT NULL,
	reason TEXT NOT NULL DEFAULT 'publish',
	created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_catalog_product_revisions_slug
	ON catalog_product_revisions(slug, id DESC);
