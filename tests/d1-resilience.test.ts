import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { isTransientD1Error, withD1Retry } from '../src/lib/d1-retry.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('D1 retry recovers internal availability failures with bounded backoff', async () => {
	let attempts = 0;
	const delays: number[] = [];
	const result = await withD1Retry(async () => {
		attempts += 1;
		if (attempts < 3) throw new Error('D1_ERROR: internal error; reference = test');
		return 'ok';
	}, { delaysMs: [10, 20, 30], sleep: async (delay) => { delays.push(delay); } });
	assert.equal(result, 'ok');
	assert.equal(attempts, 3);
	assert.deepEqual(delays, [10, 20]);
	assert.equal(isTransientD1Error(new Error('D1_ERROR: internal error; reference = x')), true);
	assert.equal(isTransientD1Error(new Error('D1_ERROR: daily read limit exceeded')), true);
	assert.equal(isTransientD1Error(new Error('D1_ERROR: account exceeded its daily read limit')), true);
});

test('D1 retry never repeats constraint or application errors', async () => {
	let attempts = 0;
	await assert.rejects(() => withD1Retry(async () => {
		attempts += 1;
		throw new Error('D1_ERROR: UNIQUE constraint failed: orders.order_number');
	}, { delaysMs: [1, 1], sleep: async () => {} }), /UNIQUE constraint/);
	assert.equal(attempts, 1);
});

test('checkout submission does not compete with optional tracking writes', () => {
	const checkout = read('../src/components/CheckoutModal.astro');
	const start = checkout.indexOf('async function placeOrder(paymentMethod)');
	const criticalStart = checkout.indexOf('setSubmitting(true)', start);
	const beforeCritical = checkout.slice(start, criticalStart);
	assert.ok(start >= 0 && criticalStart > start);
	assert.doesNotMatch(beforeCritical, /sendCheckoutStage\(|captureAbandoned\(/);
	assert.match(beforeCritical, /Do not launch optional D1 writes/);
	const orders = read('../src/lib/orders.ts');
	assert.match(orders, /withD1Retry\(\(\) => db\.prepare\(codDuplicateLookupSql/);
	assert.match(orders, /Recover that exact order/);
});
