import assert from 'node:assert/strict';
import { createHash, randomInt } from 'node:crypto';
import products from '../src/data/products.json' with { type: 'json' };

const baseUrl = process.env.JV_TEST_BASE_URL || 'http://localhost:8787';
const payuKey = 'local-test-key';
const payuSalt = 'local-test-salt';
const runSuffix = String(randomInt(1_000_000, 10_000_000));
const testPhone = (slot) => `90${slot}${runSuffix}`;

function product(slug) {
	const found = products.find((entry) => entry.slug === slug);
	assert.ok(found, `Missing product ${slug}`);
	return found;
}

function payloadFor(slug, paymentMethod, phone) {
	const item = product(slug);
	const variant = item.variants[0];
	return {
		browserId: `contract-${slug}-${Date.now()}`,
		name: 'Automated Contract Test',
		phone,
		address: '123 Local Contract Test Street',
		landmark: 'Local Test Only',
		pincode: '110001',
		city: 'New Delhi',
		state: 'Delhi',
		items: [{
			slug,
			title: 'FORGED TITLE MUST BE REPLACED',
			variant: variant.title,
			variantId: variant.id,
			price: 1,
			qty: 1,
		}],
		paymentMethod,
		meta: { consent: false },
	};
}

async function jsonPost(path, body, extraHeaders = {}) {
	const response = await fetch(baseUrl + path, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', ...extraHeaders },
		body: JSON.stringify(body),
		redirect: 'manual',
	});
	const json = await response.json().catch(() => null);
	return { response, json };
}

function hidden(html, name) {
	const pattern = new RegExp(`<input[^>]+name="${name}"[^>]+value="([^"]*)"`);
	const match = html.match(pattern);
	assert.ok(match, `Missing PayU field ${name}`);
	return match[1];
}

function reversePayuHash(fields, status) {
	const input = [
		payuSalt, status, '', '', '', '', '', '', '', '', '', fields.udf1,
		fields.email, fields.firstname, fields.productinfo, fields.amount,
		fields.txnid, payuKey,
	].join('|');
	return createHash('sha512').update(input).digest('hex');
}

async function initiatePayu(body) {
	const response = await fetch(baseUrl + '/api/payu/initiate', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	});
	assert.equal(response.status, 200, 'PayU initiate should succeed');
	assert.match(response.headers.get('content-type') || '', /text\/html/);
	const html = await response.text();
	return {
		txnid: hidden(html, 'txnid'),
		amount: hidden(html, 'amount'),
		productinfo: hidden(html, 'productinfo'),
		firstname: hidden(html, 'firstname'),
		email: hidden(html, 'email'),
		phone: hidden(html, 'phone'),
		udf1: hidden(html, 'udf1'),
	};
}

async function callback(fields, status) {
	const body = new URLSearchParams({
		...fields,
		status,
		key: payuKey,
		hash: reversePayuHash(fields, status),
	});
	return fetch(baseUrl + '/api/payu/callback', {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body,
		redirect: 'manual',
	});
}

// Generic Meta endpoint security contract. The storefront always sends true;
// the server still safely ignores malformed/false direct submissions.
{
	const denied = await jsonPost('/api/meta/events', { consent: false });
	assert.equal(denied.response.status, 204);

	const forgedPurchase = await jsonPost('/api/meta/events', {
		consent: true,
		event_name: 'Purchase',
		event_id: 'jalveda:purchase:forged-order',
		event_source_url: baseUrl + '/',
	});
	assert.equal(forgedPurchase.response.status, 400);

	const wrongOrigin = await jsonPost('/api/meta/events', {
		consent: true,
		event_name: 'PageView',
		event_id: 'jalveda:pageview:wrong-origin-test',
		event_source_url: baseUrl + '/',
	}, { Origin: 'https://attacker.invalid' });
	assert.equal(wrongOrigin.response.status, 403);
}

// COD: create once, then prove the duplicate guard returns the same order.
{
	const codPayload = payloadFor('microfiber-cleaning-roll', 'cod', testPhone(1));
	const testIp = `198.51.100.${randomInt(1, 255)}`;
	const first = await jsonPost('/api/orders', codPayload, { 'cf-connecting-ip': testIp });
	assert.equal(first.response.status, 200);
	assert.match(first.json?.orderNumber || '', /^JS\d{5,}$/);
	assert.match(first.json?.trackingToken || '', /^[a-f0-9]{32}$/);
	assert.equal(first.json?.duplicate, undefined);

	const duplicate = await jsonPost('/api/orders', codPayload, { 'cf-connecting-ip': testIp });
	assert.equal(duplicate.response.status, 200);
	assert.equal(duplicate.json?.orderNumber, first.json.orderNumber);
	assert.equal(duplicate.json?.trackingToken, first.json.trackingToken);
	assert.equal(duplicate.json?.duplicate, true);
}

// PayU verified success: one paid order, repeat callback must be idempotent.
{
	const onlinePayload = payloadFor('oval-green-crystal-pendant-necklace-set-with-bracelet', 'online_requested', testPhone(2));
	const fields = await initiatePayu(onlinePayload);
	const expected = Math.max(product(onlinePayload.items[0].slug).variants[0].price - 100, 0).toFixed(2);
	assert.equal(fields.amount, expected, 'PayU amount must use the canonical catalog price');
	const success = await callback(fields, 'success');
	assert.equal(success.status, 303);
	const firstLocation = success.headers.get('location') || '';
	assert.match(firstLocation, /payment=paid/);
	assert.match(firstLocation, /tracking=[a-f0-9]{32}/);

	const repeated = await callback(fields, 'success');
	assert.equal(repeated.status, 303);
	assert.equal(new URL(repeated.headers.get('location')).searchParams.get('order'), new URL(firstLocation).searchParams.get('order'));
}

// PayU failure: no order-backed success URL, while pending data remains safely
// recoverable for support/reconciliation.
{
	const failedPayload = payloadFor('linear-roller-color-pens-highlighters-with-6-different-curve-shapes-set-of-6', 'online_requested', testPhone(3));
	const fields = await initiatePayu(failedPayload);
	const failure = await callback(fields, 'failure');
	assert.equal(failure.status, 303);
	const location = new URL(failure.headers.get('location'));
	assert.equal(location.searchParams.get('payment'), 'failed');
	assert.equal(location.searchParams.get('order'), null);

	const repeatedFailure = await callback(fields, 'failure');
	assert.equal(repeatedFailure.status, 303);
	assert.equal(new URL(repeatedFailure.headers.get('location')).searchParams.get('payment'), 'failed');
}

console.log(`Storefront contract passed: ${products.length} products loaded, COD dedup passed, PayU success/failure/idempotency passed, Meta endpoint security passed.`);
