import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
	nimbusListLastPage,
	nimbusListRows,
	nimbusShipmentCandidate,
	preferNimbusCandidate,
} from '../src/lib/nimbus-backfill-logic.ts';

test('Nimbus shipment pagination accepts documented common response wrappers', () => {
	const rows = [{ id: 1, order_number: 'JS00001' }, { id: 2, order_number: 'JS00002' }];
	assert.deepEqual(nimbusListRows({ data: { current_page: 1, last_page: 3, data: rows } }), rows);
	assert.equal(nimbusListLastPage({ data: { current_page: 1, last_page: 3, data: rows } }), 3);
	assert.deepEqual(nimbusListRows({ status: true, shipments: rows }), rows);
});

test('shipment candidates extract order, AWB and normalized terminal status', () => {
	const candidate = nimbusShipmentCandidate({
		id: 1790593,
		order_id: 3099321,
		order_number: 'JS00123',
		awb_number: '59616858350',
		status_code: 'RT-DL',
		updated_at: '2026-07-14 19:30:00',
	});
	assert.equal(candidate.references.orderNumber, 'JS00123');
	assert.equal(candidate.references.shipmentId, '1790593');
	assert.equal(candidate.references.orderId, '3099321');
	assert.equal(candidate.references.awb, '59616858350');
	assert.equal(candidate.status, 'rto');
	assert.equal(candidate.eventTime, '2026-07-14 19:30:00');
});

test('candidate selection prefers newer events and otherwise the most advanced status', () => {
	const pending = nimbusShipmentCandidate({ order_number: 'JS1', awb_number: 'A1', status: 'booked' });
	const delivered = nimbusShipmentCandidate({ order_number: 'JS1', awb_number: 'A1', status: 'DL' });
	assert.equal(preferNimbusCandidate(pending, delivered).status, 'delivered');
	const newerPending = nimbusShipmentCandidate({ order_number: 'JS1', awb_number: 'A1', status: 'booked', updated_at: '2026-07-15 10:00:00' });
	const olderDelivered = nimbusShipmentCandidate({ order_number: 'JS1', awb_number: 'A1', status: 'DL', updated_at: '2026-07-14 10:00:00' });
	assert.equal(preferNimbusCandidate(newerPending, olderDelivered).status, 'confirmed');
});

test('backfill is single-run, rate-limited to 2/s, bounded, dry-run first, and never calls the webhook', () => {
	const source = readFileSync(new URL('../src/lib/nimbus-backfill.ts', import.meta.url), 'utf8');
	const route = readFileSync(new URL('../src/pages/api/admin/nimbus-backfill.ts', import.meta.url), 'utf8');
	assert.match(source, /NIMBUS_BACKFILL_MIN_INTERVAL_MS = 500/);
	assert.match(source, /NIMBUS_BACKFILL_MAX_PAGES = 50/);
	assert.match(source, /response\.status === 429/);
	assert.match(source, /one controlled retry; never a retry storm/);
	assert.match(source, /nimbus_backfill_lock/);
	assert.match(source, /NIMBUS_BASE\}\/orders/);
	// The shipments list is the only source of journey states (in transit /
	// delivered / RTO); it goes through the same throttled client and the same
	// page cap as the orders list.
	assert.match(source, /NIMBUS_BASE\}\/shipments\?page=\$\{page\}/);
	assert.match(source, /page <= NIMBUS_BACKFILL_MAX_PAGES/);
	assert.doesNotMatch(source, /api\/nimbus\/webhook|webhook_events/);
	assert.match(route, /dryRun = true/);
	assert.match(route, /acquireNimbusBackfillLock/);
	assert.match(route, /finally/);
});

test('a live replacement booking always outranks its cancelled sibling (BPO address-edit rebooks)', () => {
	// Real GET /orders shape for a rebooked order: no AWB, no timestamps —
	// just the order id, the shared order number, and an order-level status.
	const cancelledOriginal = nimbusShipmentCandidate({ id: '171275737', order_number: 'JS00344', status: 'cancelled' });
	const liveReplacement = nimbusShipmentCandidate({ id: '171277904', order_number: 'JS00344', status: 'booked' });
	assert.equal(cancelledOriginal.status, 'cancelled');
	assert.equal(liveReplacement.status, 'confirmed');
	// The live row wins regardless of encounter order.
	assert.equal(preferNimbusCandidate(cancelledOriginal, liveReplacement).references.id, '171277904');
	assert.equal(preferNimbusCandidate(liveReplacement, cancelledOriginal).references.id, '171277904');
	// An unrecognized-status row must NOT displace a cancelled one.
	const unrecognized = nimbusShipmentCandidate({ id: '171280000', order_number: 'JS00344', status: 'weird_state' });
	assert.equal(preferNimbusCandidate(cancelledOriginal, unrecognized).references.id, '171275737');
	// Two cancelled rows fall back to the existing tie-breakers.
	const cancelledTwo = nimbusShipmentCandidate({ id: '171275738', order_number: 'JS00344', status: 'cancelled' });
	assert.equal(preferNimbusCandidate(cancelledOriginal, cancelledTwo).status, 'cancelled');
});

test('backfill relinks rebooked orders by Nimbus order id and escapes the stored cancellation', () => {
	const source = readFileSync(new URL('../src/lib/nimbus-backfill.ts', import.meta.url), 'utf8');
	// GET /orders rows carry no AWB, so the recreated order id is the signal.
	assert.match(source, /nimbusOrderId !== order\.nimbus_id/);
	assert.match(source, /isRebook = liveCandidate && newShipment/);
	assert.match(source, /escapeCancel = liveCandidate && order\.fulfillment_status === 'cancelled'/);
	assert.match(source, /rebook_count=rebook_count\+1/);
	assert.match(source, /rebooks\+\+/);
});

test('shipment rows carry the journey truth and overlay the booking-level candidates', () => {
	// Real GET /shipments row shape.
	const moving = nimbusShipmentCandidate({
		id: '84107498', order_id: '171199801', order_number: '#38548',
		status: 'in transit', awb_number: '40441742092056', event_time: '2026-07-16 00:49:53', created: '2026-07-15',
	});
	assert.equal(moving.status, 'in_transit');
	assert.equal(moving.references.orderId, '171199801');
	assert.equal(moving.references.awb, '40441742092056');
	assert.equal(moving.eventTime, '2026-07-16 00:49:53');

	const source = readFileSync(new URL('../src/lib/nimbus-backfill.ts', import.meta.url), 'utf8');
	// The overlay exists, matches by Nimbus order id, and never lets a
	// cancelled (replaced) shipment row override the live journey.
	assert.match(source, /fetchShipmentTruth/);
	assert.match(source, /\/shipments\?page=/);
	assert.match(source, /candidate\.status === 'cancelled'\) continue/);
	assert.match(source, /shipmentOverlays/);
});
