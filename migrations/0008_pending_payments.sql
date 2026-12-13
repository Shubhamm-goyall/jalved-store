-- Holds an online order's details WHILE the customer is at PayU. The real order
-- is created only when PayU confirms payment (in the callback), so unpaid /
-- abandoned online attempts never become orders.
CREATE TABLE IF NOT EXISTS pending_payments (
	txnid       TEXT PRIMARY KEY,
	payload     TEXT NOT NULL,
	amount      REAL NOT NULL,
	created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Links a created order back to its PayU txnid (idempotency for repeat callbacks).
ALTER TABLE orders ADD COLUMN payu_txnid TEXT;
CREATE INDEX IF NOT EXISTS idx_orders_txnid ON orders(payu_txnid);
