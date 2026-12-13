ALTER TABLE customers ADD COLUMN email TEXT;
ALTER TABLE orders ADD COLUMN email TEXT;

CREATE INDEX IF NOT EXISTS idx_orders_email ON orders(email);
