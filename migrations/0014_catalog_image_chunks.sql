-- Dynamic product image storage for accounts without Hosted Images or R2.
-- Chunks stay comfortably below D1's per-value limit and are reassembled only
-- for the three cached WebP delivery sizes.
CREATE TABLE IF NOT EXISTS catalog_image_chunks (
	image_id TEXT NOT NULL,
	chunk_index INTEGER NOT NULL,
	content_type TEXT NOT NULL,
	data BLOB NOT NULL,
	created_at TEXT NOT NULL DEFAULT (datetime('now')),
	PRIMARY KEY (image_id, chunk_index)
);
CREATE INDEX IF NOT EXISTS idx_catalog_image_chunks_created ON catalog_image_chunks(created_at);
