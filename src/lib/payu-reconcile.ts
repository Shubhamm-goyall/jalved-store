import { env } from 'cloudflare:workers';
import { createOrder, type OrderPayload } from './orders';
import { verifyPaymentWithPayu } from './payu';

type PendingRow = { txnid: string; payload: string; amount: number; status: string };
type ExistingOrder = { order_number: string };

export type ReconcileResult = {
	txnid: string;
	ok: boolean;
	orderNumber?: string;
	status: string;
	reason?: string;
};

async function existingOrder(txnid: string): Promise<ExistingOrder | null> {
	return env.DB.prepare(`SELECT order_number FROM orders WHERE payu_txnid=? LIMIT 1`).bind(txnid).first<ExistingOrder>();
}

async function reconcileOne(row: PendingRow, key: string, salt: string, mode?: string): Promise<ReconcileResult> {
	const existing = await existingOrder(row.txnid);
	if (existing) return { txnid: row.txnid, ok: true, orderNumber: existing.order_number, status: 'already_created' };

	const verified = await verifyPaymentWithPayu({ key, salt, txnid: row.txnid, mode, expectedAmount: Number(row.amount) });
	if (!verified.verified) {
		await env.DB.prepare(`UPDATE pending_payments SET status=?,last_error=?,payu_id=?,updated_at=datetime('now') WHERE txnid=?`)
			.bind(verified.status === 'failed' ? 'failed' : 'review', verified.reason || 'not_verified', verified.payuId || null, row.txnid).run();
		return { txnid: row.txnid, ok: false, status: verified.status || 'not_verified', reason: verified.reason };
	}

	const claim = await env.DB.prepare(
		`UPDATE pending_payments SET status='processing',last_error=NULL,payu_id=?,updated_at=datetime('now')
		 WHERE txnid=? AND (status IN ('pending','review','failed') OR (status='processing' AND updated_at < datetime('now','-5 minutes')))
		 RETURNING txnid,payload,amount,status`
	).bind(verified.payuId || null, row.txnid).first<PendingRow>();
	if (!claim) {
		const raced = await existingOrder(row.txnid);
		return raced
			? { txnid: row.txnid, ok: true, orderNumber: raced.order_number, status: 'already_created' }
			: { txnid: row.txnid, ok: false, status: 'processing', reason: 'another_callback_is_processing' };
	}

	try {
		const payload = JSON.parse(claim.payload) as OrderPayload & { _ip?: string | null; _ua?: string | null };
		const order = await createOrder(payload, {
			ip: payload._ip || null,
			userAgent: payload._ua || null,
			paymentStatus: 'paid',
			pushNimbus: true,
			payuTxnId: row.txnid,
		});
		await env.DB.prepare(`DELETE FROM pending_payments WHERE txnid=?`).bind(row.txnid).run();
		return { txnid: row.txnid, ok: true, orderNumber: order.orderNumber, status: 'created' };
	} catch (error) {
		const raced = await existingOrder(row.txnid);
		if (raced) return { txnid: row.txnid, ok: true, orderNumber: raced.order_number, status: 'already_created' };
		const reason = error instanceof Error ? error.message.slice(0, 300) : 'order_creation_failed';
		await env.DB.prepare(`UPDATE pending_payments SET status='review',last_error=?,updated_at=datetime('now') WHERE txnid=?`)
			.bind(reason, row.txnid).run();
		return { txnid: row.txnid, ok: false, status: 'review', reason };
	}
}

export async function reconcilePendingPayments(limit = 20): Promise<ReconcileResult[]> {
	const typedEnv = env as typeof env & { PAYU_KEY?: string; PAYU_SALT?: string; PAYU_MODE?: string };
	if (!typedEnv.PAYU_KEY || !typedEnv.PAYU_SALT) throw new Error('PayU credentials are not configured.');
	const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
	const rows = await env.DB.prepare(
		`SELECT txnid,payload,amount,status FROM pending_payments WHERE provider='payu' ORDER BY created_at ASC LIMIT ?`
	).bind(safeLimit).all<PendingRow>();
	const results: ReconcileResult[] = [];
	for (const row of rows.results || []) {
		results.push(await reconcileOne(row, typedEnv.PAYU_KEY, typedEnv.PAYU_SALT, typedEnv.PAYU_MODE));
	}
	return results;
}
