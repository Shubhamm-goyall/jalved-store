import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
	cashfreeWebhookSignature,
	cashfreeWebhookTimestampIsFresh,
	verifyCashfreeWebhookSignature,
} from '../src/lib/cashfree-signature.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('Cashfree webhook signature uses the exact timestamp plus raw payload', async () => {
	const timestamp = '1784197800000';
	const rawBody = '{"type":"PAYMENT_SUCCESS_WEBHOOK","data":{"order":{"order_id":"CFJEXAMPLE123456"}}}';
	const secret = 'test_cashfree_secret';
	const expected = createHmac('sha256', secret).update(timestamp + rawBody).digest('base64');
	const actual = await cashfreeWebhookSignature(timestamp, rawBody, secret);
	assert.equal(actual, expected);
	assert.equal(await verifyCashfreeWebhookSignature({ timestamp, rawBody, signature: actual, secret }), true);
	assert.equal(await verifyCashfreeWebhookSignature({ timestamp, rawBody: `${rawBody} `, signature: actual, secret }), false);
	assert.equal(await verifyCashfreeWebhookSignature({ timestamp, rawBody, signature: `${actual.slice(0, -2)}AA`, secret }), false);
});

test('Cashfree webhook timestamps reject stale and malformed replays', () => {
	const now = 1_784_197_800_000;
	assert.equal(cashfreeWebhookTimestampIsFresh(String(now), now), true);
	assert.equal(cashfreeWebhookTimestampIsFresh(String(now - 299_999), now), true);
	assert.equal(cashfreeWebhookTimestampIsFresh(String(now - 300_001), now), false);
	assert.equal(cashfreeWebhookTimestampIsFresh('not-a-timestamp', now), false);
});

test('Cashfree API requests use protected credentials, current version and idempotency', () => {
	const api = read('../src/lib/cashfree.ts');
	assert.match(api, /https:\/\/api\.cashfree\.com\/pg/);
	assert.match(api, /https:\/\/sandbox\.cashfree\.com\/pg/);
	assert.match(api, /'x-api-version': config\.apiVersion/);
	assert.match(api, /'x-client-id': config\.appId/);
	assert.match(api, /'x-client-secret': config\.secretKey/);
	assert.match(api, /'x-idempotency-key'/);
	assert.match(api, /for \(let attempt = 0; attempt < 2; attempt \+= 1\)/);
	assert.match(api, /timeoutMs: attempt === 0 \? 9_000 : 13_000/);
	assert.match(api, /retryableCashfreeFailure/);
	assert.match(api, /CASHFREE_DEFAULT_API_VERSION = '2025-01-01'/);
	assert.match(api, /order_currency: 'INR'/);
	assert.doesNotMatch(api, /console\.(?:log|info).*secret/i);
});

test('Cashfree checkout stores the full pending order before creating a hosted session', () => {
	const initiate = read('../src/pages/api/cashfree/initiate.ts');
	const checkout = read('../src/components/CheckoutModal.astro');
	const orders = read('../src/lib/orders.ts');
	const pendingInsert = initiate.indexOf('INSERT INTO pending_payments');
	const remoteCreate = initiate.indexOf('createCashfreePaymentOrder({');
	assert.ok(pendingInsert >= 0 && remoteCreate > pendingInsert);
	assert.match(initiate, /paymentMethod !== 'online_requested'/);
	assert.match(initiate, /computeOrderTotal\(payload\)/);
	assert.match(orders, /export function computeOrderTotal/);
	assert.match(initiate, /returnUrl: `\$\{origin\}\/api\/cashfree\/return\?order_id=\{order_id\}`/);
	assert.match(initiate, /notifyUrl: `\$\{origin\}\/api\/cashfree\/webhook`/);
	assert.match(initiate, /crypto\.randomUUID\(\)/);
	assert.match(checkout, /script\.src = 'https:\/\/sdk\.cashfree\.com\/js\/v3\/cashfree\.js'/);
	assert.match(checkout, /Cashfree\(\{ mode: paymentSession\.mode/);
	// Cashfree's standard hosted checkout is the compatibility path across
	// Safari and Facebook/Instagram in-app browsers.
	assert.match(checkout, /redirectTarget: '_self'/);
	assert.doesNotMatch(checkout, /redirectTarget: '_modal'/);
	assert.match(checkout, /data-jv-cashfree-state/);
	assert.match(checkout, /cashfreeSdkPromise = null/);
	assert.match(checkout, /sessionStorage\.setItem\('jv_cashfree_retry_url'/);
	assert.doesNotMatch(checkout, /\/api\/payu\/initiate/);
});

test('cancelled Cashfree hosted checkout returns fail clearly and retry the same product', () => {
	const paymentReturn = read('../src/pages/api/cashfree/return.ts');
	const thankYou = read('../src/pages/thank-you.astro');
	assert.match(paymentReturn, /result\.status === 'active'[\s\S]*payment: 'failed'/);
	assert.match(thankYou, /result\.status === 'active' \|\| result\.status === 'failed'/);
	assert.match(thankYou, /checkDelays = \[1500, 2500, 4000, 6500, 10000, 15000\]/);
	assert.match(thankYou, /sessionStorage\.getItem\('jv_cashfree_retry_url'\)/);
	assert.match(thankYou, /cta\.textContent = 'Try payment again'/);
	assert.match(thankYou, /cta\.setAttribute\('href', retryUrl\)/);
});

test('official Cashfree mark replaces the retired PayU storefront asset', () => {
	const page = read('../src/pages/products/[slug].astro');
	const mark = read('../public/brand/cashfree.svg');
	assert.equal((page.match(/\/brand\/cashfree\.svg/g) || []).length, 3);
	assert.match(mark, /fill="#04AB61"/);
	assert.match(mark, /fill="#FBB016"/);
	assert.doesNotMatch(page, /\/brand\/payu\.svg/);
});

test('only a server-verified PAID Cashfree order can create a JalVed order', () => {
	const finalizer = read('../src/lib/cashfree-order.ts');
	const webhook = read('../src/pages/api/cashfree/webhook.ts');
	assert.match(finalizer, /const remote = await fetchCashfreeOrder\(orderId\)/);
	assert.match(finalizer, /remoteOrder\.order_id !== orderId/);
	assert.match(finalizer, /state !== 'paid'/);
	assert.match(finalizer, /order_currency \|\| ''\)\.toUpperCase\(\) !== 'INR'/);
	assert.match(finalizer, /exactAmount\(Number\(remoteOrder\.order_amount\), Number\(pending\.amount\)\)/);
	assert.match(finalizer, /UPDATE pending_payments SET status='processing'/);
	assert.match(finalizer, /paymentProvider: 'cashfree'/);
	assert.match(finalizer, /paymentReference: orderId/);
	assert.match(webhook, /const rawBody = await request\.text\(\)/);
	assert.match(webhook, /verifyCashfreeWebhookSignature/);
	assert.match(webhook, /PAYMENT_SUCCESS_WEBHOOK/);
	assert.match(webhook, /paymentStatus === 'SUCCESS'/);
	assert.match(webhook, /waitUntil\(finalizeCashfreeOrder/);
});

test('payment migration preserves old PayU data and enforces provider-reference uniqueness', () => {
	const migration = read('../migrations/0025_cashfree_payments.sql');
	const db = new DatabaseSync(':memory:');
	db.exec(`
		CREATE TABLE pending_payments (txnid TEXT PRIMARY KEY, payload TEXT NOT NULL, amount REAL NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')));
		CREATE TABLE orders (id INTEGER PRIMARY KEY, payu_txnid TEXT);
		INSERT INTO pending_payments (txnid,payload,amount) VALUES ('TX-OLD','{}',499);
		INSERT INTO orders (payu_txnid) VALUES ('TX-PAID');
	`);
	db.exec(migration);
	const pending = db.prepare(`SELECT provider FROM pending_payments WHERE txnid='TX-OLD'`).get() as { provider: string };
	const order = db.prepare(`SELECT payment_provider,payment_reference FROM orders WHERE payu_txnid='TX-PAID'`).get() as { payment_provider: string; payment_reference: string };
	assert.equal(pending.provider, 'payu');
	assert.equal(order.payment_provider, 'payu');
	assert.equal(order.payment_reference, 'TX-PAID');
	db.exec(`INSERT INTO orders (payment_provider,payment_reference) VALUES ('cashfree','CFJ123456789012');`);
	assert.throws(() => db.exec(`INSERT INTO orders (payment_provider,payment_reference) VALUES ('cashfree','CFJ123456789012');`));
	db.close();
});

test('new PayU payment creation is permanently retired but legacy callbacks remain', () => {
	const initiate = read('../src/pages/api/payu/initiate.ts');
	const callback = read('../src/pages/api/payu/callback.ts');
	const legacyReconcile = read('../src/lib/payu-reconcile.ts');
	assert.match(initiate, /status: 410/);
	assert.doesNotMatch(initiate, /secure\.payu\.in|createPaymentHash|INSERT INTO pending_payments/);
	assert.match(callback, /export const POST/);
	assert.match(callback, /export const GET/);
	assert.match(legacyReconcile, /WHERE provider='payu'/);
});
