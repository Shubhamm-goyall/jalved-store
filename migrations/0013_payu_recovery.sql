-- Make prepaid callbacks recoverable and atomically claimable. Failed or
-- interrupted callbacks remain visible for reconciliation instead of deleting
-- the customer's paid checkout data.
ALTER TABLE pending_payments ADD COLUMN status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE pending_payments ADD COLUMN last_error TEXT;
ALTER TABLE pending_payments ADD COLUMN payu_id TEXT;
ALTER TABLE pending_payments ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_payu_txnid_unique
	ON orders(payu_txnid) WHERE payu_txnid IS NOT NULL;
