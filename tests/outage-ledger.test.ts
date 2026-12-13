import assert from 'node:assert/strict';
import test from 'node:test';
import {
	cashfreePurchaseEventId,
	getOutageOrder,
	outageOrderTotal,
	preserveCashfreeOutageOrder,
	preserveCodOutageOrder,
	removeOutageOrder,
	updateOutageOrder,
} from '../src/lib/order-outage-ledger.ts';

class FakeKv {
	values = new Map<string, string>();
	async put(key: string, value: string) { this.values.set(key, value); }
	async get<T>(key: string) { const value = this.values.get(key); return value ? JSON.parse(value) as T : null; }
	async delete(key: string) { this.values.delete(key); }
}

const payload = {
	name: 'D1 Outage Test', phone: '9999999999', address: 'Test address', pincode: '110001', city: 'Delhi', state: 'Delhi',
	items: [{ slug: 'sugar-nabhi-oil', title: 'Sugar Nabhi Oil', variant: '1 bottle', variantId: 123, price: 899, qty: 1 }],
	paymentMethod: 'cod' as const,
};

test('COD queue acceptance is independently visible and removable without D1', async () => {
	const kv = new FakeKv();
	const runtime = { ORDER_OUTAGE_LEDGER: kv as unknown as KVNamespace };
	await preserveCodOutageOrder('JVQTEST123', payload, { paymentStatus: 'pending', pushNimbus: true }, runtime);
	const record = await getOutageOrder('cod', 'JVQTEST123', runtime);
	assert.equal(record?.payload.phone, '9999999999');
	assert.equal(record?.state, 'queued');
	assert.equal(record?.queueProtected, true);
	assert.equal(outageOrderTotal(record!), 899);
	await removeOutageOrder('cod', 'JVQTEST123', runtime);
	assert.equal(await getOutageOrder('cod', 'JVQTEST123', runtime), null);
});

test('Cashfree outage record preserves exact amount and one stable Purchase identity', async () => {
	const kv = new FakeKv();
	const runtime = { ORDER_OUTAGE_LEDGER: kv as unknown as KVNamespace };
	const orderId = 'CFJ1234567890123456';
	const stored = JSON.stringify({ ...payload, paymentMethod: 'online_requested', _ip: '203.0.113.4', _ua: 'test-phone' });
	await preserveCashfreeOutageOrder({ orderId, payloadJson: stored, amount: 799 }, runtime);
	const record = await getOutageOrder('cashfree', orderId, runtime);
	assert.equal(record?.amount, 799);
	assert.equal(record?.opts?.ip, '203.0.113.4');
	assert.equal(record?.opts?.purchaseEventId, cashfreePurchaseEventId(orderId));
	assert.equal(record?.queueProtected, false);
	assert.equal('_ip' in (record?.payload || {}), false);
	await updateOutageOrder('cashfree', orderId, { state: 'paid_queued', metaPurchaseSentAt: '2026-07-17T00:00:00.000Z' }, runtime);
	assert.equal((await getOutageOrder('cashfree', orderId, runtime))?.state, 'paid_queued');
});
