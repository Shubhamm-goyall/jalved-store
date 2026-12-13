import type { APIRoute } from 'astro';
import { env, waitUntil } from 'cloudflare:workers';
import { finalizeCashfreeOrder, validCashfreeOrderId } from '../../../lib/cashfree-order';
import { confirmCashfreeDuringD1Outage } from '../../../lib/cashfree-outage';
import { cashfreeWebhookTimestampIsFresh, verifyCashfreeWebhookSignature } from '../../../lib/cashfree-signature';
import { isTransientD1Error } from '../../../lib/d1-retry';
import { enqueueCashfreeFinalize } from '../../../lib/order-failover';
import { updateOutageOrder } from '../../../lib/order-outage-ledger';

export const prerender = false;
const MAX_WEBHOOK_BYTES = 32_768;

type CashfreeWebhook = {
	type?: string;
	data?: {
		order?: { order_id?: string; order_amount?: number; order_currency?: string };
		payment?: { cf_payment_id?: string | number; payment_status?: string; payment_amount?: number; payment_currency?: string; payment_message?: string };
	};
};

export const POST: APIRoute = async ({ request }) => {
	const length = Number(request.headers.get('content-length') || 0);
	if (Number.isFinite(length) && length > MAX_WEBHOOK_BYTES) return Response.json({ ok: false }, { status: 413 });

	const typedEnv = env as typeof env & { CASHFREE_SECRET_KEY?: string };
	const secret = typedEnv.CASHFREE_SECRET_KEY?.trim() || '';
	if (!secret) return Response.json({ ok: false, error: 'not_configured' }, { status: 503 });
	const signature = request.headers.get('x-webhook-signature') || '';
	const timestamp = request.headers.get('x-webhook-timestamp') || '';
	const version = request.headers.get('x-webhook-version') || '';
	if (!signature || !cashfreeWebhookTimestampIsFresh(timestamp) || !['2025-01-01', '2023-08-01'].includes(version)) {
		return Response.json({ ok: false, error: 'invalid_headers' }, { status: 401 });
	}

	const rawBody = await request.text();
	if (!rawBody || new TextEncoder().encode(rawBody).byteLength > MAX_WEBHOOK_BYTES) return Response.json({ ok: false }, { status: 413 });
	if (!(await verifyCashfreeWebhookSignature({ timestamp, rawBody, signature, secret }))) {
		return Response.json({ ok: false, error: 'invalid_signature' }, { status: 401 });
	}

	let payload: CashfreeWebhook;
	try { payload = JSON.parse(rawBody) as CashfreeWebhook; }
	catch { return Response.json({ ok: false, error: 'invalid_json' }, { status: 400 }); }

	const orderId = String(payload.data?.order?.order_id || '').trim();
	if (!validCashfreeOrderId(orderId)) return Response.json({ ok: true });
	const payment = payload.data?.payment;
	const paymentStatus = String(payment?.payment_status || '').toUpperCase();
	const paymentId = String(payment?.cf_payment_id || '').slice(0, 100);

	try {
		if (payload.type === 'PAYMENT_SUCCESS_WEBHOOK' && paymentStatus === 'SUCCESS') {
			// Persist only the terminal success signal before acknowledging. The
			// slower Cashfree status verification + order creation continues after
			// the 200 response and is also recoverable from Admin Studio.
			await env.DB.prepare(
				`UPDATE pending_payments SET status='paid_notified',provider_payment_id=?,last_error=NULL,updated_at=datetime('now')
				 WHERE txnid=? AND provider='cashfree' AND status<>'processing'
				   AND (status<>'paid_notified' OR COALESCE(provider_payment_id,'')<>?)`
			).bind(paymentId || null, orderId, paymentId).run();
			await env.DB.prepare(
				`UPDATE orders SET payment_gateway_id=COALESCE(payment_gateway_id,?)
				 WHERE payment_provider='cashfree' AND payment_reference=?`
			).bind(paymentId || null, orderId).run();
			try {
				waitUntil(finalizeCashfreeOrder(orderId).then(async (result) => {
					if (!result.ok && result.status === 'error') await enqueueCashfreeFinalize(orderId);
				}).catch(async (error) => {
					console.error('[cashfree/webhook] background finalize failed', error);
					if (isTransientD1Error(error)) await enqueueCashfreeFinalize(orderId);
				}));
			}
			catch { /* return/status reconciliation remains available */ }
		} else if (['FAILED', 'USER_DROPPED'].includes(paymentStatus)) {
			const detail = `cashfree_${paymentStatus.toLowerCase()}:${String(payment?.payment_message || '').slice(0, 250)}`;
			await env.DB.prepare(
				`UPDATE pending_payments SET status='failed',provider_payment_id=?,last_error=?,updated_at=datetime('now')
				 WHERE txnid=? AND provider='cashfree' AND status NOT IN ('paid_notified','processing')
				   AND (status<>'failed' OR COALESCE(provider_payment_id,'')<>? OR COALESCE(last_error,'')<>?)`
			).bind(paymentId || null, detail, orderId, paymentId, detail).run();
		}
		return Response.json({ ok: true });
	} catch (error) {
		console.error('[cashfree/webhook] persistence failed', error);
		if (isTransientD1Error(error)) {
			if (payload.type === 'PAYMENT_SUCCESS_WEBHOOK' && paymentStatus === 'SUCCESS') {
				try {
					await enqueueCashfreeFinalize(orderId);
					try {
						waitUntil(confirmCashfreeDuringD1Outage(orderId, { alreadyQueued: true, providerPaymentId: paymentId })
							.catch((outageError) => console.error('[cashfree/webhook] D1-independent confirmation failed', outageError)));
					} catch { /* Queue replay remains authoritative. */ }
					// Acknowledge only after an independent durable system accepted the
					// verified reference. The queue will retry D1 until it recovers.
					return Response.json({ ok: true, queued: true });
				} catch (queueError) {
					console.error('[cashfree/webhook] failover queue unavailable', queueError);
				}
			} else if (['FAILED', 'USER_DROPPED'].includes(paymentStatus)) {
				try {
					await updateOutageOrder('cashfree', orderId, {
						state: 'failed',
						providerPaymentId: paymentId || undefined,
						lastError: `cashfree_${paymentStatus.toLowerCase()}`,
					}, env);
				} catch { /* signed failure is terminal and needs no retry storm */ }
				return Response.json({ ok: true, queued: false });
			}
		}
		return Response.json({ ok: false }, { status: 500 });
	}
};
