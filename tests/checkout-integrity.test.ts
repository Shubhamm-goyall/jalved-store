import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { COD_ATOMIC_INSERT_GUARD_SQL, codAtomicGuardBindings } from '../src/lib/order-dedup.ts';
import { normalizeClientIp } from '../src/lib/request.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('COD duplicate protection checks phone, browser and IP independently', () => {
	const orders = read('../src/lib/orders.ts');
	const dedup = read('../src/lib/order-dedup.ts');
	const migration = read('../migrations/0021_global_atomic_cod_dedup.sql');
	assert.match(dedup, /phone: '-30 days'/);
	assert.match(dedup, /browser: '-30 days'/);
	assert.match(dedup, /ip: '-30 days'/);
	assert.match(orders, /paymentMethod === 'cod'/);
	assert.match(orders, /codDuplicateLookupSql\(check\.column\)/);
	assert.doesNotMatch(dedup, /primary_slug/);
	assert.match(orders, /SELECT \?,[\s\S]*COD_ATOMIC_INSERT_GUARD_SQL[\s\S]*RETURNING order_number/);
	assert.match(orders, /duplicateReason: dup\.reason/);
	assert.match(dedup, /existing_phone\.phone=\?/);
	assert.match(dedup, /existing_browser\.browser_id=\?/);
	assert.match(dedup, /existing_ip\.ip=\?/);
	assert.doesNotMatch(dedup, /existing\.payment_method='cod' AND \(/);
	assert.match(migration, /DROP INDEX IF EXISTS idx_orders_dedup_phone/);
	assert.match(migration, /idx_orders_cod_phone_recent/);
	assert.match(migration, /idx_orders_cod_browser_recent/);
	assert.match(migration, /idx_orders_cod_ip_recent/);
});

test('atomic COD insert blocks aliases independently by phone, browser and IP', () => {
	const db = new DatabaseSync(':memory:');
	db.exec(`CREATE TABLE orders (
		order_number TEXT PRIMARY KEY,
		phone TEXT NOT NULL,
		browser_id TEXT,
		ip TEXT,
		primary_slug TEXT,
		payment_method TEXT NOT NULL,
		created_at TEXT NOT NULL DEFAULT (datetime('now'))
	)`);
	const insert = db.prepare(`INSERT INTO orders
		(order_number,phone,browser_id,ip,primary_slug,payment_method)
		SELECT ?,?,?,?,?,'cod'
		${COD_ATOMIC_INSERT_GUARD_SQL}
		RETURNING order_number`);
	const attempt = (order: string, phone: string, browser: string, ip: string, slug: string) =>
		insert.get(order, phone, browser, ip, slug, ...codAtomicGuardBindings(phone, browser, ip));
	const reset = () => db.exec('DELETE FROM orders');

	assert.ok(attempt('JS10001', '9000000001', 'browser-a', '203.0.113.1', 'product-a'));
	assert.equal(attempt('JS10002', '9000000001', 'browser-b', '203.0.113.2', 'alias-product-b'), undefined);

	reset();
	assert.ok(attempt('JS10003', '9000000001', 'browser-a', '203.0.113.1', 'product-a'));
	assert.equal(attempt('JS10004', '9000000002', 'browser-a', '203.0.113.2', 'alias-product-b'), undefined);

	reset();
	assert.ok(attempt('JS10005', '9000000001', 'browser-a', '203.0.113.1', 'product-a'));
	assert.equal(attempt('JS10006', '9000000002', 'browser-b', '203.0.113.1', 'alias-product-b'), undefined);
	assert.ok(attempt('JS10007', '9000000002', 'browser-b', '203.0.113.2', 'product-c'));

	// Every identity remains blocked across products throughout the rolling
	// month, then becomes eligible again after the 30-day window expires.
	reset();
	assert.ok(attempt('JS10008', '9000000001', 'browser-a', '203.0.113.1', 'product-a'));
	db.exec(`UPDATE orders SET created_at=datetime('now','-29 days')`);
	assert.equal(attempt('JS10009', '9000000001', 'browser-b', '203.0.113.2', 'product-b'), undefined);

	reset();
	assert.ok(attempt('JS10010', '9000000001', 'browser-a', '203.0.113.1', 'product-a'));
	db.exec(`UPDATE orders SET created_at=datetime('now','-31 days')`);
	assert.ok(attempt('JS10009', '9000000001', 'browser-a', '203.0.113.1', 'product-b'));
	db.close();
});

test('prepaid attempts remain unrestricted while repeat callbacks stay idempotent', () => {
	const orders = read('../src/lib/orders.ts');
	const initiate = read('../src/pages/api/cashfree/initiate.ts');
	const finalize = read('../src/lib/cashfree-order.ts');
	const legacyCallback = read('../src/pages/api/payu/callback.ts');
	assert.match(initiate, /function newCashfreeOrderId/);
	assert.match(initiate, /crypto\.getRandomValues/);
	assert.doesNotMatch(initiate, /codDuplicate|findCodDuplicate/);
	assert.match(finalize, /payment_provider='cashfree' AND payment_reference=\?/);
	assert.match(finalize, /status='processing'/);
	assert.match(legacyCallback, /WHERE payu_txnid = \?/);
	assert.match(orders, /Prepaid attempts deliberately bypass/);
});

test('abandoned captures preserve COD and prepaid intent separately without repeat writes', () => {
	const endpoint = read('../src/pages/api/abandoned.ts');
	const checkout = read('../src/components/CheckoutModal.astro');
	const migration = read('../migrations/0016_checkout_integrity_and_cost_guards.sql');
	assert.match(endpoint, /ON CONFLICT\(phone,checkout_mode\)/);
	assert.match(endpoint, /requestedMode === 'cod'.*requestedMode === 'prepaid'/s);
	assert.match(endpoint, /WHERE abandoned_checkouts\.recovered<>0/);
	assert.match(checkout, /checkoutIntent/);
	assert.match(checkout, /checkoutMode: state\.checkoutIntent/);
	assert.match(migration, /UNIQUE INDEX.*idx_abandoned_phone_mode/s);
});

test('client IP parsing uses the first valid proxy address only', () => {
	assert.equal(normalizeClientIp('203.0.113.8, 10.0.0.1'), '203.0.113.8');
	assert.equal(normalizeClientIp('2001:db8::1'), '2001:db8::1');
	assert.equal(normalizeClientIp('not an ip'), null);
});

test('high-volume write endpoints reject oversized payloads and logging is sampled', () => {
	const track = read('../src/pages/api/track.ts');
	const abandoned = read('../src/pages/api/abandoned.ts');
	const funnel = read('../src/pages/api/checkout-funnel.ts');
	const wrangler = read('../wrangler.jsonc');
	assert.match(track, /contentLength > 2048/);
	assert.match(abandoned, /contentLength > 8192/);
	assert.match(funnel, /> 4096/);
	assert.match(wrangler, /"head_sampling_rate"\s*:\s*0\.1/);
	assert.doesNotMatch(wrangler, /"cpu_ms"/);
	assert.doesNotMatch(wrangler, /"limits"/);
});

test('checkout form funnel is idempotent, non-PII and purchase-authoritative', () => {
	const migration = read('../migrations/0018_checkout_form_funnel.sql');
	const endpoint = read('../src/pages/api/checkout-funnel.ts');
	const checkout = read('../src/components/CheckoutModal.astro');
	const orders = read('../src/lib/orders.ts');
	assert.match(migration, /CREATE TABLE IF NOT EXISTS checkout_form_funnels/);
	assert.match(migration, /checkout_id\s+TEXT PRIMARY KEY/);
	assert.match(migration, /opened_at\s+TEXT/);
	assert.match(migration, /filled_at\s+TEXT/);
	assert.match(migration, /purchased_at\s+TEXT/);
	assert.match(endpoint, /stage === 'opened'.*stage === 'filled'/s);
	assert.match(endpoint, /ON CONFLICT\(checkout_id\) DO UPDATE/);
	assert.doesNotMatch(endpoint, /body\.(?:name|phone|address|pincode|city|state)/);
	assert.match(checkout, /function newCheckoutId/);
	assert.match(checkout, /sendCheckoutStage\('opened'\)/);
	assert.match(checkout, /sendCheckoutStage\('filled'\)/);
	assert.match(checkout, /checkoutId: state\.checkoutId/);
	const orderInsert = orders.indexOf('INSERT INTO orders');
	const purchaseWrite = orders.indexOf('INSERT INTO checkout_form_funnels');
	assert.ok(orderInsert >= 0 && purchaseWrite > orderInsert);
	assert.match(orders, /purchased_at=COALESCE/);
	assert.match(orders, /checkout funnel Purchase recording failed/);
});
