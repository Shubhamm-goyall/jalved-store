-- Uploadable site assets (e.g. the header logo), stored as base64 so the
-- store owner can replace them from /admin without a redeploy.
CREATE TABLE IF NOT EXISTS site_assets (
	key          TEXT PRIMARY KEY,
	content_type TEXT NOT NULL,
	data         TEXT NOT NULL,
	updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
