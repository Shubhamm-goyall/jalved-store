import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
	extractNimbusReferences,
	nimbusHmacBase64,
	normalizeNimbusEventTime,
	normalizeNimbusStatus,
	shouldApplyNimbusStatus,
	verifyNimbusHmac,
} from '../src/lib/nimbus-webhook.ts';

test('Nimbus status labels and tracking codes normalize without treating RTO/undelivered as customer delivery', () => {
	const cases: Array<[string, string]> = [
		['PP', 'confirmed'],
		['IT', 'in_transit'],
		['EX', 'in_transit'],
		['OFD', 'in_transit'],
		['DL', 'delivered'],
		['RT-IT', 'rto'],
		['RTO delivered', 'rto'],
		['Undelivered - address issue', 'in_transit'],
		['Cancelled by seller', 'cancelled'],
		['Reached at nearest hub', null as unknown as string],
	];
	for (const [raw, expected] of cases) assert.equal(normalizeNimbusStatus(raw), expected, raw);
});

test('HMAC matches Nimbus/PHP base64 SHA-256 contract and rejects tampering', async () => {
	const secret = 'test-secret-that-is-long-enough';
	const body = new TextEncoder().encode('{"awb_number":"4152912381315","status":"in transit"}');
	const expected = createHmac('sha256', secret).update(body).digest('base64');
	assert.equal(await nimbusHmacBase64(secret, body), expected);
	assert.equal(await verifyNimbusHmac(secret, body, expected), true);
	assert.equal(await verifyNimbusHmac(secret, new TextEncoder().encode('{"changed":true}'), expected), false);
	assert.equal(await verifyNimbusHmac(secret, body, null), false);
});

test('nested Nimbus API responses expose references needed to link the first AWB event', () => {
	assert.deepEqual(extractNimbusReferences({
		data: {
			shipment: { shipment_id: 1790593, awb_number: '59616858350' },
			order: { order_id: 3099321, order_number: 'JS00225' },
		},
	}), {
		orderNumber: 'JS00225',
		orderId: '3099321',
		shipmentId: '1790593',
		awb: '59616858350',
	});
});

test('duplicate, stale, and terminal-state webhook events cannot add writes or regress fulfillment', () => {
	assert.equal(shouldApplyNimbusStatus('pending', 'confirmed'), true);
	assert.equal(shouldApplyNimbusStatus('confirmed', 'in_transit'), true);
	assert.equal(shouldApplyNimbusStatus('in_transit', 'in_transit'), false);
	assert.equal(shouldApplyNimbusStatus('in_transit', 'confirmed'), false);
	assert.equal(shouldApplyNimbusStatus('delivered', 'rto'), false);
	assert.equal(shouldApplyNimbusStatus('in_transit', 'delivered', '2026-07-15 12:00:00', '2026-07-14 12:00:00'), true);
	assert.equal(shouldApplyNimbusStatus('confirmed', 'in_transit', '2026-07-15 12:00:00', '2026-07-15 11:59:59'), false);
	assert.equal(normalizeNimbusEventTime('2021-02-26 16:19:59'), '2021-02-26 16:19:59');
	assert.equal(normalizeNimbusEventTime('not-a-date'), null);
});

test('webhook route verifies the raw body header, is size-bounded, and accepts HMAC or the legacy key, and has no event-log write path', () => {
	const route = readFileSync(new URL('../src/pages/api/nimbus/webhook.ts', import.meta.url), 'utf8');
	assert.match(route, /request\.arrayBuffer\(\)/);
	assert.match(route, /X-Hmac-SHA256/);
	assert.match(route, /NIMBUS_WEBHOOK_MAX_BYTES/);
	assert.match(route, /changed: false/);
	// The legacy `?key=<secret>` delivery URL stays accepted: when this route
	// briefly became HMAC-only, NimbusPost (still configured with that URL) got
	// 401s and fulfilment silently froze for every new order. HMAC remains
	// preferred and is never bypassed when a signature header is present.
	assert.match(route, /searchParams\.get\('key'\)/);
	assert.match(route, /legacyOk = !signature && legacyKey\.length > 0 && safeEqual\(legacyKey, secret\)/);
	assert.match(route, /if \(!signedOk && !legacyOk\)/);
	assert.doesNotMatch(route, /webhook_events|INSERT INTO/);
	assert.doesNotMatch(route, /order_number=\? OR nimbus_awb=\?/);
	assert.match(route, /WHERE nimbus_awb=\? AND nimbus_awb IS NOT NULL AND nimbus_awb<>''/);
	assert.match(route, /accountGuard.*nimbus_account_id/s);
	assert.match(route, /WHERE nimbus_id=\? AND nimbus_id IS NOT NULL AND nimbus_id<>''/);
	assert.match(route, /if \(awbChanged\).*assignments\.push\(`nimbus_awb=\?`\)/s);
	assert.match(route, /if \(idChanged\).*assignments\.push\(`nimbus_id=\?`\)/s);
	assert.doesNotMatch(route, /nimbus_awb=COALESCE/);
	assert.match(route, /fulfillment_status NOT IN \('delivered','cancelled','rto'\)/);
	assert.match(route, /WHEN 'in_transit' THEN 2/);
});

test('Nimbus ID lookup has a bounded partial index instead of a full orders scan', () => {
	const migration = readFileSync(new URL('../migrations/0023_nimbus_id_lookup_index.sql', import.meta.url), 'utf8');
	assert.match(migration, /CREATE INDEX IF NOT EXISTS idx_orders_nimbus_id/);
	assert.match(migration, /WHERE nimbus_id IS NOT NULL AND nimbus_id <> ''/);
	assert.doesNotMatch(migration, /CREATE TABLE|INSERT|UPDATE|DELETE/);
});

test('migration stores bounded state on orders and never creates a webhook event table', () => {
	const migration = readFileSync(new URL('../migrations/0022_nimbus_webhook_state.sql', import.meta.url), 'utf8');
	assert.match(migration, /ADD COLUMN nimbus_awb TEXT/);
	assert.match(migration, /ADD COLUMN nimbus_event_at TEXT/);
	assert.match(migration, /CREATE UNIQUE INDEX/);
	assert.doesNotMatch(migration, /CREATE TABLE/);
});

test('future order creation preserves a primitive Nimbus order ID and initial AWB when supplied', () => {
	const nimbus = readFileSync(new URL('../src/lib/nimbus.ts', import.meta.url), 'utf8');
	const orders = readFileSync(new URL('../src/lib/orders.ts', import.meta.url), 'utf8');
	assert.match(nimbus, /typeof data\.data === 'string' \|\| typeof data\.data === 'number'/);
	assert.match(nimbus, /orderId: references\.orderId \|\| references\.id/);
	assert.match(orders, /nimbus_status=\?, nimbus_id=\?, nimbus_awb=\?/);
});

test('rebooked shipments (address edits) follow the replacement journey instead of dying as cancellations', () => {
	const route = readFileSync(new URL('../src/pages/api/nimbus/webhook.ts', import.meta.url), 'utf8');
	// A different AWB for a known order is the BPO cancel-and-recreate flow;
	// a cancelled row that never linked an AWB is resurrected by any live event.
	assert.match(route, /isReplacementShipment = order\.nimbus_awb[\s\S]{0,80}references\.awb !== order\.nimbus_awb[\s\S]{0,80}order\.fulfillment_status === 'cancelled'/);
	// The replaced shipment's late cancellation must never kill the live journey.
	assert.match(route, /staleRebookCancel/);
	// The relink escapes terminal states, adopts the new AWB, and counts the rebook.
	assert.match(route, /rebook_count=rebook_count\+1/);
	assert.match(route, /rebooked: true/);
	// Rebook relink must run BEFORE the monotonic same-shipment guards.
	assert.ok(route.indexOf('isReplacementShipment') < route.indexOf('shouldApplyNimbusStatus(order.fulfillment_status'));
	const migration = readFileSync(new URL('../migrations/0024_rebook_tracking.sql', import.meta.url), 'utf8');
	assert.match(migration, /ADD COLUMN rebook_count INTEGER NOT NULL DEFAULT 0/);
	assert.doesNotMatch(migration, /CREATE TABLE/);
});
