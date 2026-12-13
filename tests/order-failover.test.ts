import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('storefront has an independent queue producer and retrying consumer', () => {
	const config = read('../wrangler.jsonc');
	const worker = read('../src/worker.ts');
	const failover = read('../src/lib/order-failover.ts');
	assert.match(config, /"main": "src\/worker\.ts"/);
	assert.match(config, /"binding": "ORDER_FAILOVER_QUEUE"/);
	assert.match(config, /"queue": "jalved-order-failover"/);
	assert.match(config, /"dead_letter_queue": "jalved-order-failover-dlq"/);
	assert.match(config, /"max_concurrency": 1/);
	assert.match(worker, /fetch: astro\.fetch/);
	assert.match(worker, /queue\(batch: MessageBatch<OrderFailoverMessage>/);
	assert.match(failover, /message\.retry\(\{ delaySeconds: failoverRetryDelaySeconds\(message\.attempts\) \}\)/);
	assert.match(failover, /message\.ack\(\)/);
	assert.match(config, /"binding": "ORDER_OUTAGE_LEDGER"/);
	assert.match(config, /"crons": \[[^\]]*"17 \* \* \* \*"[^\]]*\]/);
	assert.match(worker, /scheduled\(controller: ScheduledController/);
	assert.match(worker, /await reconcileOutageLedger\(runtimeEnv\)/);
});

test('COD accepts a durable queued reference only for D1 availability failures', () => {
	const ordersApi = read('../src/pages/api/orders.ts');
	const checkout = read('../src/components/CheckoutModal.astro');
	const thankYou = read('../src/pages/thank-you.astro');
	assert.match(ordersApi, /if \(isTransientD1Error\(err\)\)/);
	assert.match(ordersApi, /await enqueueCodOrder\(payload, createOpts\)/);
	assert.match(ordersApi, /status: 202/);
	assert.match(ordersApi, /orderNumber: queued\.reference, queued: true/);
	assert.match(checkout, /data\.queued \? '&queued=1'/);
	assert.match(thankYou, /Your order details are safely saved and will be confirmed automatically/);
});

test('Cashfree session is withheld until an outage checkout reaches the independent queue', () => {
	const initiate = read('../src/pages/api/cashfree/initiate.ts');
	const webhook = read('../src/pages/api/cashfree/webhook.ts');
	const remoteCreate = initiate.indexOf('createCashfreePaymentOrder({');
	const queueWrite = initiate.indexOf('await enqueueCashfreePending', remoteCreate);
	const sessionResponse = initiate.indexOf('paymentSessionId: created.data.payment_session_id', queueWrite);
	assert.ok(remoteCreate >= 0 && queueWrite > remoteCreate && sessionResponse > queueWrite);
	assert.match(webhook, /await enqueueCashfreeFinalize\(orderId\)/);
	assert.match(webhook, /return Response\.json\(\{ ok: true, queued: true \}\)/);
});

test('queued delivery remains idempotent and does not log customer payloads', () => {
	const failover = read('../src/lib/order-failover.ts');
	assert.match(failover, /await createOrder\(message\.payload, message\.opts\)/);
	assert.match(failover, /ON CONFLICT\(txnid\) DO NOTHING/);
	assert.doesNotMatch(failover, /console\.(?:log|error)\([^\n]*(?:payload|phone|address|name)/i);
});

test('long D1 outages use a low-volume 20-hour ledger reconciliation window', () => {
	const failover = read('../src/lib/order-failover.ts');
	assert.match(failover, /OUTAGE_LEDGER_PREFIX/);
	assert.match(failover, /20 \* 60 \* 60 \* 1000/);
	assert.match(failover, /limit: 1000/);
	assert.match(failover, /key\.metadata\?\.queueProtected/);
	assert.match(failover, /record\.state === 'paid_queued'/);
	assert.match(failover, /type: 'cashfree_pending'/);
	assert.match(failover, /type: 'cashfree_finalize'/);
});

test('prepaid outage Purchase reuses one stable Cashfree event ID on direct delivery and D1 replay', () => {
	const outage = read('../src/lib/cashfree-outage.ts');
	const orders = read('../src/lib/orders.ts');
	const finalizer = read('../src/lib/cashfree-order.ts');
	assert.match(outage, /cashfreePurchaseEventId\(orderId\)/);
	assert.match(outage, /sendMetaEvent/);
	assert.match(finalizer, /purchaseEventId: cashfreePurchaseEventId\(orderId\)/);
	assert.match(orders, /opts\.purchaseEventId \|\| `jalveda:purchase:/);
	assert.match(orders, /opts\.paymentProvider === 'cashfree'/);
});
