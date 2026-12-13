-- Recovery leads exclude anyone who already placed an order, including legacy
-- phone formats such as "+91 90000 00000". The normalized comparison used to
-- scan every order once per candidate lead (millions of rows per page load).
-- Index the exact deterministic expression so the robust comparison stays a
-- point lookup without changing or rewriting historical customer data.
CREATE INDEX IF NOT EXISTS idx_orders_phone_last10
	ON orders(substr(replace(replace(replace(replace(replace(trim(phone),'+',''),' ',''),'-',''),'(',''),')',''),-10));
