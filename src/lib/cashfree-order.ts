import { env } from 'cloudflare:workers';
import { fetchCashfreeOrder, type CashfreeOrder } from './cashfree';
import { cashfreePurchaseEventId, removeOutageOrder } from './order-outage-ledger';
import { createOrder, type OrderPayload } from './orders';

type PendingCashfreeRow = {
	txnid: string;
	payload: string;
	amount: number;
	status: string;
	provider_payment_id: string | null;
};

type ExistingOrder = {
	order_number: string;
	meta_tracking_token: string | null;
};

export type CashfreeFinalizeResult = {
	ok: boolean;
	status: 'paid' | 'active' | 'failed' | 'processing' | 'missing' | 'error';
	orderNumber?: string;
	trackingToken?: string;
	error?: string;
};

export function validCashfreeOrderId(value: string): boolean {
	return /^CFJ[A-Za-z0-9_-]{12,42}$/.test(value);
}

async function existingCashfreeOrder(orderId: string): Promise<ExistingOrder | null> {
	return env.DB.prepare(
		`SELECT order_number,meta_tracking_token FROM orders
		 WHERE payment_provider='cashfree' AND payment_reference=? LIMIT 1`
	).bind(orderId).first<ExistingOrder>();
}

function exactAmount(left: number, right: number): boolean {
	return Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) < 0.005;
}

function remoteState(order: CashfreeOrder): CashfreeFinalizeResult['status'] {
	const status = String(order.order_status || '').toUpperCase();
	if (status === 'PAID') return 'paid';
	if (status === 'ACTIVE') return 'active';
	if (['EXPIRED', 'TERMINATED', 'TERMINATION_REQUESTED'].includes(status)) return 'failed';
	return 'processing';
}

async function recordPendingState(orderId: string, status: 'pending' | 'failed' | 'review', detail: string): Promise<void> {
	await env.DB.prepare(
		`UPDATE pending_payments SET status=?,last_error=?,updated_at=datetime('now')
		 WHERE txnid=? AND provider='cashfree'
		   AND (status<>? OR COALESCE(last_error,'')<>?)`
	).bind(status, detail.slice(0, 400), orderId, status, detail.slice(0, 400)).run();
}

/**
 * The only function allowed to turn a Cashfree attempt into a JalVed order.
 * It never trusts the return URL or webhook alone: Cashfree's Get Order API
 * must report PAID and the amount/currency must match the pending checkout.
 */
export async function finalizeCashfreeOrder(orderId: string): Promise<CashfreeFinalizeResult> {
	if (!validCashfreeOrderId(orderId)) return { ok: false, status: 'missing', error: 'Invalid Cashfree order reference.' };

	const existing = await existingCashfreeOrder(orderId);
	if (existing) {
		return {
			ok: true,
			status: 'paid',
			orderNumber: existing.order_number,
			trackingToken: existing.meta_tracking_token || undefined,
		};
	}

	const pending = await env.DB.prepare(
		`SELECT txnid,payload,amount,status,provider_payment_id FROM pending_payments
		 WHERE txnid=? AND provider='cashfree' LIMIT 1`
	).bind(orderId).first<PendingCashfreeRow>();
	if (!pending) return { ok: false, status: 'missing', error: 'Cashfree payment attempt was not found.' };

	const remote = await fetchCashfreeOrder(orderId);
	if (!remote.ok) {
		await recordPendingState(orderId, 'review', remote.error);
		return { ok: false, status: 'error', error: remote.error };
	}
	const remoteOrder = remote.data;
	if (remoteOrder.order_id !== orderId) {
		await recordPendingState(orderId, 'review', 'cashfree_order_reference_mismatch');
		return { ok: false, status: 'error', error: 'Cashfree returned a mismatched order reference.' };
	}
	const state = remoteState(remoteOrder);
	if (state !== 'paid') {
		const pendingStatus = state === 'failed' ? 'failed' : 'pending';
		await recordPendingState(orderId, pendingStatus, `cashfree_status_${String(remoteOrder.order_status || 'unknown').toLowerCase()}`);
		return { ok: false, status: state };
	}
	if (String(remoteOrder.order_currency || '').toUpperCase() !== 'INR' || !exactAmount(Number(remoteOrder.order_amount), Number(pending.amount))) {
		await recordPendingState(orderId, 'review', 'cashfree_amount_or_currency_mismatch');
		return { ok: false, status: 'error', error: 'Cashfree amount verification failed.' };
	}

	const claim = await env.DB.prepare(
		`UPDATE pending_payments SET status='processing',last_error=NULL,updated_at=datetime('now')
		 WHERE txnid=? AND provider='cashfree' AND (
		   status IN ('pending','review','failed','paid_notified') OR
		   (status='processing' AND updated_at < datetime('now','-5 minutes'))
		 ) RETURNING txnid,payload,amount,status,provider_payment_id`
	).bind(orderId).first<PendingCashfreeRow>();
	if (!claim) {
		const raced = await existingCashfreeOrder(orderId);
		return raced
			? { ok: true, status: 'paid', orderNumber: raced.order_number, trackingToken: raced.meta_tracking_token || undefined }
			: { ok: false, status: 'processing' };
	}

	try {
		const payload = JSON.parse(claim.payload) as OrderPayload & { _ip?: string | null; _ua?: string | null };
		const order = await createOrder(payload, {
			ip: payload._ip || null,
			userAgent: payload._ua || null,
			paymentStatus: 'paid',
			pushNimbus: true,
			paymentProvider: 'cashfree',
			paymentReference: orderId,
			paymentGatewayId: claim.provider_payment_id || undefined,
			purchaseEventId: cashfreePurchaseEventId(orderId),
		});
		await env.DB.prepare(`DELETE FROM pending_payments WHERE txnid=? AND provider='cashfree'`).bind(orderId).run();
		try { await removeOutageOrder('cashfree', orderId, env); }
		catch (error) { console.error('[cashfree-order] outage ledger cleanup deferred', error); }
		return { ok: true, status: 'paid', orderNumber: order.orderNumber, trackingToken: order.trackingToken };
	} catch (error) {
		const raced = await existingCashfreeOrder(orderId);
		if (raced) return { ok: true, status: 'paid', orderNumber: raced.order_number, trackingToken: raced.meta_tracking_token || undefined };
		const detail = error instanceof Error ? error.message.slice(0, 400) : 'cashfree_order_creation_failed';
		await recordPendingState(orderId, 'review', detail);
		return { ok: false, status: 'error', error: detail };
	}
}

export async function reconcileCashfreePayments(limit = 20): Promise<Array<CashfreeFinalizeResult & { reference: string }>> {
	const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
	const rows = await env.DB.prepare(
		`SELECT txnid FROM pending_payments WHERE provider='cashfree'
		 ORDER BY CASE WHEN status='paid_notified' THEN 0 ELSE 1 END,created_at ASC LIMIT ?`
	).bind(safeLimit).all<{ txnid: string }>();
	const results: Array<CashfreeFinalizeResult & { reference: string }> = [];
	for (const row of rows.results || []) results.push({ reference: row.txnid, ...(await finalizeCashfreeOrder(row.txnid)) });
	return results;
}
