import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { createOrder, type OrderPayload } from '../../../lib/orders';
import { isValidResponseHash, verifyPaymentWithPayu } from '../../../lib/payu';

export const prerender = false;

type PaymentResult = 'paid' | 'failed' | 'processing';
type PendingPayment = { payload: string; amount: number; status: string };

function storefrontOrigin(request: Request, configured?: string): string {
	return configured || new URL(request.url).origin;
}

function redirectToThankYou(origin: string, orderNumber: string, status: PaymentResult, trackingToken = '') {
	const url = new URL('/thank-you/', origin);
	if (orderNumber) url.searchParams.set('order', orderNumber);
	if (trackingToken) url.searchParams.set('tracking', trackingToken);
	url.searchParams.set('method', 'online');
	url.searchParams.set('payment', status);
	return new Response(null, { status: 303, headers: { Location: url.toString(), 'Cache-Control': 'no-store' } });
}

function errorSummary(fields: Record<string, string>, fallback: string): string {
	return [fallback, fields.error, fields.error_Message, fields.field9]
		.filter(Boolean)
		.join(': ')
		.slice(0, 500);
}

async function existingOrder(db: D1Database, txnid: string) {
	return db.prepare(`SELECT order_number,meta_tracking_token FROM orders WHERE payu_txnid = ? LIMIT 1`)
		.bind(txnid)
		.first<{ order_number: string; meta_tracking_token: string | null }>();
}

async function handlePayuResponse(request: Request): Promise<Response> {
	const typedEnv = env as typeof env & {
		PAYU_KEY?: string;
		PAYU_SALT?: string;
		PAYU_MODE?: string;
		PUBLIC_STORE_ORIGIN?: string;
	};
	const origin = storefrontOrigin(request, typedEnv.PUBLIC_STORE_ORIGIN);
	const db = env.DB;

	let fields: Record<string, string> = {};
	try {
		const contentType = request.headers.get('content-type') || '';
		if (contentType.includes('application/json')) {
			const parsed = await request.json();
			if (parsed && typeof parsed === 'object') {
				for (const [key, value] of Object.entries(parsed)) fields[key] = String(value ?? '');
			}
		} else {
			const formData = await request.formData();
			formData.forEach((value, key) => (fields[key] = String(value)));
		}
	} catch {
		return redirectToThankYou(origin, '', 'processing');
	}

	const txnid = (fields.txnid || '').trim();
	if (!txnid) return redirectToThankYou(origin, '', 'processing');

	try {
		const existing = await existingOrder(db, txnid);
		if (existing) return redirectToThankYou(origin, existing.order_number, 'paid', existing.meta_tracking_token || '');

		const pending = await db.prepare(`SELECT payload,amount,status FROM pending_payments WHERE txnid = ? LIMIT 1`)
			.bind(txnid).first<PendingPayment>();
		if (!pending) {
			console.error('[payu/callback] callback has no pending payment', { txnid, status: fields.status || '' });
			return redirectToThankYou(origin, '', 'processing');
		}

		const payuKey = typedEnv.PAYU_KEY || '';
		const payuSalt = typedEnv.PAYU_SALT || '';
		const postedAmount = Number(fields.amount);
		const amountMatches = Number.isFinite(postedAmount) && Math.abs(postedAmount - Number(pending.amount)) < 0.005;
		const identityMatches = fields.key === payuKey && fields.udf1 === txnid;
		const hashValid = !!payuKey && !!payuSalt && await isValidResponseHash(fields, payuSalt);
		const postedSuccess = (fields.status || '').toLowerCase() === 'success';
		let verified = postedSuccess && hashValid && identityMatches && amountMatches;
		let verificationReason = verified ? '' : errorSummary(fields, 'callback_not_verified');
		let payuId = fields.mihpayid || '';

		// A malformed/lost browser callback must not lose a successful payment.
		// Reconcile a claimed success directly with PayU before showing failure.
		if (!verified && postedSuccess && payuKey && payuSalt) {
			const reconciliation = await verifyPaymentWithPayu({
				key: payuKey,
				salt: payuSalt,
				txnid,
				mode: typedEnv.PAYU_MODE,
				expectedAmount: Number(pending.amount),
			});
			verified = reconciliation.verified;
			verificationReason = reconciliation.reason || '';
			payuId = reconciliation.payuId || payuId;
		}

		if (!verified) {
			await db.prepare(`UPDATE pending_payments SET status=?,last_error=?,payu_id=?,updated_at=datetime('now') WHERE txnid=?`)
				.bind(postedSuccess ? 'review' : 'failed', verificationReason, payuId || null, txnid).run();
			return redirectToThankYou(origin, '', postedSuccess ? 'processing' : 'failed');
		}

		// Atomically claim the payment. A repeat callback either sees the order or
		// receives a processing page; it cannot create a second order.
		const claim = await db.prepare(
			`UPDATE pending_payments SET status='processing',last_error=NULL,payu_id=?,updated_at=datetime('now')
			 WHERE txnid=? AND status IN ('pending','review','failed') RETURNING payload,amount,status`
		).bind(payuId || null, txnid).first<PendingPayment>();
		if (!claim) {
			const raced = await existingOrder(db, txnid);
			if (raced) return redirectToThankYou(origin, raced.order_number, 'paid', raced.meta_tracking_token || '');
			return redirectToThankYou(origin, '', 'processing');
		}

		const raw = JSON.parse(claim.payload) as OrderPayload & { _ip?: string | null; _ua?: string | null };
		const result = await createOrder(raw, {
			ip: raw._ip || null,
			userAgent: raw._ua || null,
			paymentStatus: 'paid',
			pushNimbus: true,
			payuTxnId: txnid,
		});
		await db.prepare(`DELETE FROM pending_payments WHERE txnid = ?`).bind(txnid).run();
		return redirectToThankYou(origin, result.orderNumber, 'paid', result.trackingToken || '');
	} catch (error) {
		console.error('[api/payu/callback] failed', { txnid, error });
		try {
			const raced = await existingOrder(db, txnid);
			if (raced) return redirectToThankYou(origin, raced.order_number, 'paid', raced.meta_tracking_token || '');
			await db.prepare(`UPDATE pending_payments SET status='review',last_error=?,updated_at=datetime('now') WHERE txnid=?`)
				.bind(error instanceof Error ? error.message.slice(0, 500) : 'callback_exception', txnid).run();
		} catch { /* preserve the original callback outcome */ }
		return redirectToThankYou(origin, '', 'processing');
	}
}

export const POST: APIRoute = async ({ request }) => handlePayuResponse(request);
export const GET: APIRoute = async ({ request }) => handlePayuResponse(request);
