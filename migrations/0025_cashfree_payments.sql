-- Make payment references provider-neutral before Cashfree becomes the active
-- prepaid gateway. Existing PayU rows remain recoverable, while all new
-- Cashfree callbacks are idempotent by provider + order reference.
ALTER TABLE pending_payments ADD COLUMN provider TEXT NOT NULL DEFAULT 'payu';
ALTER TABLE pending_payments ADD COLUMN provider_payment_id TEXT;

ALTER TABLE orders ADD COLUMN payment_provider TEXT;
ALTER TABLE orders ADD COLUMN payment_reference TEXT;
ALTER TABLE orders ADD COLUMN payment_gateway_id TEXT;

UPDATE orders
SET payment_provider='payu', payment_reference=payu_txnid
WHERE payu_txnid IS NOT NULL AND payment_reference IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_payment_reference_unique
	ON orders(payment_provider,payment_reference)
	WHERE payment_provider IS NOT NULL AND payment_reference IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_pending_payments_provider_status
	ON pending_payments(provider,status,created_at);
