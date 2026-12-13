import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { cashfreeConfig, cashfreeConfigured, createCashfreePaymentOrder } from '../../../lib/cashfree';
import { isTransientD1Error } from '../../../lib/d1-retry';
import { enqueueCashfreePending } from '../../../lib/order-failover';
import { preserveCashfreeOutageOrder } from '../../../lib/order-outage-ledger';
import { computeOrderTotal, validateOrderPayload } from '../../../lib/orders';
import { ONLINE_PAYMENTS_ENABLED } from '../../../lib/payment-availability';
import { clientIpFromRequest } from '../../../lib/request';

export const prerender = false;

function json(body: Record<string, unknown>, status = 200) {
	return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function newCashfreeOrderId(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(12));
	const random = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
	return `CFJ${Date.now().toString(36).toUpperCase()}${random}`;
}

export const POST: APIRoute = async ({ request }) => {
	if (!ONLINE_PAYMENTS_ENABLED) return json({ error: 'Online payments are unavailable. Please use Cash on Delivery.' }, 503);
	if (Number(request.headers.get('content-length') || 0) > 32_768) return json({ error: 'Request is too large.' }, 413);
	if (!cashfreeConfigured()) return json({ error: 'Online payments are being configured. Please use Cash on Delivery for now.' }, 503);

	let body: unknown;
	try { body = await request.json(); }
	catch { return json({ error: 'Invalid checkout request.' }, 400); }

	const validated = await validateOrderPayload(body);
	if ('error' in validated) return json({ error: validated.error }, 400);
	const payload = validated.payload;
	if (payload.paymentMethod !== 'online_requested') return json({ error: 'Not an online-payment order.' }, 400);

	const amount = computeOrderTotal(payload);
	if (!Number.isFinite(amount) || amount < 1) return json({ error: 'Invalid payment amount.' }, 400);

	const orderId = newCashfreeOrderId();
	const origin = (env as typeof env & { PUBLIC_STORE_ORIGIN?: string }).PUBLIC_STORE_ORIGIN || new URL(request.url).origin;
	const storedPayload = JSON.stringify({
		...payload,
		_ip: clientIpFromRequest(request),
		_ua: request.headers.get('user-agent')?.slice(0, 500) || null,
	});

	let pendingStored = false;
	let useFailoverQueue = false;
	try {
		await env.DB.prepare(
			`INSERT INTO pending_payments (txnid,payload,amount,status,provider,updated_at)
			 VALUES (?,?,?,'pending','cashfree',datetime('now'))`
		).bind(orderId, storedPayload, amount).run();
		pendingStored = true;
	} catch (error) {
		if (!isTransientD1Error(error)) {
			console.error('[cashfree/initiate] failed to preserve pending checkout', error);
			return json({ error: 'Could not start online payment. Please try again or use Cash on Delivery.' }, 500);
		}
		useFailoverQueue = true;
	}

	try {
		const created = await createCashfreePaymentOrder({
			orderId,
			amount,
			phone: payload.phone,
			name: payload.name,
			email: payload.email,
			returnUrl: `${origin}/api/cashfree/return?order_id={order_id}`,
			notifyUrl: `${origin}/api/cashfree/webhook`,
			idempotencyKey: crypto.randomUUID(),
		});
		if (!created.ok) {
			if (pendingStored) {
				try {
					await env.DB.prepare(
						`UPDATE pending_payments SET status='review',last_error=?,updated_at=datetime('now') WHERE txnid=? AND provider='cashfree'`
					).bind(created.error.slice(0, 400), orderId).run();
				} catch { /* payment did not start; no customer funds are at risk */ }
			}
			return json({ error: 'Cashfree could not start the payment. Please try again or use Cash on Delivery.' }, created.status === 401 ? 503 : 502);
		}
		if (created.data.order_id !== orderId || !created.data.payment_session_id) {
			if (pendingStored) {
				try {
					await env.DB.prepare(
						`UPDATE pending_payments SET status='review',last_error='cashfree_session_missing',updated_at=datetime('now') WHERE txnid=? AND provider='cashfree'`
					).bind(orderId).run();
				} catch { /* no usable Cashfree session was returned */ }
			}
			return json({ error: 'Cashfree did not return a valid payment session. Please try again.' }, 502);
		}
		if (useFailoverQueue) {
			// The customer has not received the payment session yet. Withhold it
			// unless the full checkout body is durably accepted outside D1.
			await enqueueCashfreePending({ orderId, payloadJson: storedPayload, amount });
		} else {
			// Keep a seven-day independent copy even when D1 was healthy at start:
			// D1 may be unavailable later when Cashfree redirects the paid customer.
			try { await preserveCashfreeOutageOrder({ orderId, payloadJson: storedPayload, amount }, env); }
			catch (error) { console.error('[cashfree/initiate] outage ledger unavailable; D1 pending row remains authoritative', error); }
		}

		const config = cashfreeConfig();
		return json({
			ok: true,
			paymentSessionId: created.data.payment_session_id,
			orderId,
			mode: config.mode,
		});
	} catch (error) {
		console.error('[cashfree/initiate] failed', error);
		return json({ error: 'Could not start online payment. Please try again or use Cash on Delivery.' }, 500);
	}
};
