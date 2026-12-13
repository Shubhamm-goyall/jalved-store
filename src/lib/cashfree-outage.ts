import { env } from 'cloudflare:workers';
import { fetchCashfreeOrder } from './cashfree';
import { validCashfreeOrderId, type CashfreeFinalizeResult } from './cashfree-order';
import { enqueueCashfreeFinalize } from './order-failover';
import {
	cashfreePurchaseEventId,
	getOutageOrder,
	outageOrderTotal,
	updateOutageOrder,
	type OutageLedgerEnv,
} from './order-outage-ledger';
import { sendMetaEvent } from './meta';

type RuntimeEnv = typeof env & OutageLedgerEnv;

function exactAmount(left: number, right: number): boolean {
	return Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) < 0.005;
}

function safeEventSourceUrl(value: string | undefined): string {
	try {
		const url = new URL(value || '');
		if (url.hostname === 'jalveda.store' || url.hostname === 'www.jalveda.store' || url.hostname === 'localhost') return url.toString();
	} catch { /* use the verified storefront origin */ }
	return 'https://jalveda.store/';
}

/**
 * Confirms a Cashfree payment without touching D1. Queue remains the durable
 * processor; KV supplies the exact checkout body and amount while D1 is down.
 */
export async function confirmCashfreeDuringD1Outage(
	orderId: string,
	options: { alreadyQueued?: boolean; providerPaymentId?: string } = {},
	runtimeEnv: RuntimeEnv = env as RuntimeEnv,
): Promise<CashfreeFinalizeResult> {
	if (!validCashfreeOrderId(orderId)) return { ok: false, status: 'missing', error: 'Invalid Cashfree order reference.' };
	const record = await getOutageOrder('cashfree', orderId, runtimeEnv);
	if (!record) return { ok: false, status: 'missing', error: 'Cashfree outage record was not found.' };

	const remote = await fetchCashfreeOrder(orderId, runtimeEnv);
	if (!remote.ok) return { ok: false, status: 'error', error: remote.error };
	if (remote.data.order_id !== orderId) return { ok: false, status: 'error', error: 'Cashfree returned a mismatched order reference.' };
	const state = String(remote.data.order_status || '').toUpperCase();
	if (state === 'ACTIVE') return { ok: false, status: 'active' };
	if (['EXPIRED', 'TERMINATED', 'TERMINATION_REQUESTED'].includes(state)) {
		await updateOutageOrder('cashfree', orderId, { state: 'failed', lastError: `cashfree_status_${state.toLowerCase()}` }, runtimeEnv);
		return { ok: false, status: 'failed' };
	}
	if (state !== 'PAID') return { ok: false, status: 'processing' };
	if (String(remote.data.order_currency || '').toUpperCase() !== 'INR' || !exactAmount(Number(remote.data.order_amount), outageOrderTotal(record))) {
		await updateOutageOrder('cashfree', orderId, { lastError: 'cashfree_amount_or_currency_mismatch' }, runtimeEnv);
		return { ok: false, status: 'error', error: 'Cashfree amount verification failed.' };
	}

	if (!options.alreadyQueued) await enqueueCashfreeFinalize(orderId, runtimeEnv);
	const now = new Date().toISOString();
	await updateOutageOrder('cashfree', orderId, {
		state: 'paid_queued',
		queueProtected: true,
		providerPaymentId: options.providerPaymentId,
		lastQueuedAt: now,
	}, runtimeEnv);

	// A D1 outage must not delay prepaid Purchase learning. The stable Cashfree
	// event ID is reused when the queued order reaches D1, so Meta deduplicates
	// webhook, return-page and reconciliation races into one Purchase.
	if (record.payload.meta?.consent) {
		const items = record.payload.items;
		const total = outageOrderTotal(record);
		try {
			const delivery = await sendMetaEvent({
				eventName: 'Purchase',
				eventId: cashfreePurchaseEventId(orderId),
				eventSourceUrl: safeEventSourceUrl(record.payload.meta.eventSourceUrl),
				customData: {
					value: total,
					currency: 'INR',
					content_type: 'product',
					content_ids: items.map((item) => String(item.variantId || item.slug)),
					contents: items.map((item) => ({ id: String(item.variantId || item.slug), quantity: item.qty, item_price: item.price })),
					num_items: items.reduce((sum, item) => sum + item.qty, 0),
					order_id: orderId,
					payment_method: 'prepaid',
					event_source: 'jalveda_storefront',
				},
				identity: {
					phone: record.payload.phone,
					name: record.payload.name,
					city: record.payload.city,
					state: record.payload.state,
					pincode: record.payload.pincode,
					browserId: record.payload.browserId,
					fbp: record.payload.meta.fbp,
					fbc: record.payload.meta.fbc,
					clientIpAddress: record.opts?.ip,
					clientUserAgent: record.opts?.userAgent,
				},
			}, runtimeEnv);
			if (delivery.ok) await updateOutageOrder('cashfree', orderId, { metaPurchaseSentAt: now }, runtimeEnv);
		} catch (error) {
			console.error('[cashfree-outage] Meta Purchase delivery failed', error);
		}
	}

	return { ok: true, status: 'paid', orderNumber: orderId };
}
