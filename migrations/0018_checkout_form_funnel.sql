-- One durable row per checkout-form journey. Browser events may arrive out of
-- order, so each stage is an idempotent timestamp on the same checkout_id.
-- Purchase is written server-side only after the order itself is durable.
CREATE TABLE IF NOT EXISTS checkout_form_funnels (
	checkout_id   TEXT PRIMARY KEY,
	browser_id    TEXT,
	slug          TEXT NOT NULL,
	product_title TEXT,
	variant_id    TEXT,
	payment_mode  TEXT NOT NULL DEFAULT 'unknown',
	utm_source    TEXT,
	utm_campaign  TEXT,
	user_agent    TEXT,
	opened_at     TEXT,
	filled_at     TEXT,
	purchased_at  TEXT,
	order_number  TEXT,
	created_at    TEXT NOT NULL DEFAULT (datetime('now')),
	updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_checkout_funnel_opened
	ON checkout_form_funnels(opened_at);
CREATE INDEX IF NOT EXISTS idx_checkout_funnel_slug_opened
	ON checkout_form_funnels(slug, opened_at);
CREATE INDEX IF NOT EXISTS idx_checkout_funnel_browser_opened
	ON checkout_form_funnels(browser_id, opened_at);
CREATE INDEX IF NOT EXISTS idx_checkout_funnel_purchased
	ON checkout_form_funnels(purchased_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_checkout_funnel_order
	ON checkout_form_funnels(order_number)
	WHERE order_number IS NOT NULL;
