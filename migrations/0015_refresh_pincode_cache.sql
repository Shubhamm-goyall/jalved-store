-- Older rows were cached indefinitely, so renamed districts/states could keep
-- appearing even after the upstream postal directory changed. Start fresh;
-- the API now repopulates this table on demand with a 30-day freshness window.
DELETE FROM pincodes;
CREATE INDEX IF NOT EXISTS idx_pincodes_updated_at ON pincodes(updated_at);
