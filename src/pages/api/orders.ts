import type { APIRoute } from 'astro';
import { isTransientD1Error } from '../../lib/d1-retry';
import { enqueueCodOrder } from '../../lib/order-failover';
import { createOrder, validateOrderPayload } from '../../lib/orders';
import { clientIpFromRequest } from '../../lib/request';

export const prerender = false;

function jsonError(message: string, status = 400) {
	return new Response(JSON.stringify({ error: message }), { status, headers: { 'Content-Type': 'application/json' } });
}

// COD orders are created immediately here. ONLINE orders are NOT created here —
// Cashfree creates them only after a server-verified PAID status, so an unpaid
// or abandoned payment attempt never becomes an order.
export const POST: APIRoute = async ({ request }) => {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return jsonError('Invalid JSON body.');
	}

	const v = await validateOrderPayload(body);
	if ('error' in v) return jsonError(v.error);
	const payload = v.payload;

	if (payload.paymentMethod !== 'cod') {
		return jsonError('Online orders must be placed through the payment flow.');
	}

	const createOpts = {
		ip: clientIpFromRequest(request),
		userAgent: request.headers.get('user-agent'),
		paymentStatus: 'pending' as const,
		pushNimbus: true,
	};
	try {
		const result = await createOrder(payload, createOpts);
		return new Response(JSON.stringify(result), { status: 200, headers: { 'Content-Type': 'application/json' } });
	} catch (err) {
		if (isTransientD1Error(err)) {
			try {
				const queued = await enqueueCodOrder(payload, createOpts);
				return new Response(JSON.stringify({ orderNumber: queued.reference, queued: true }), {
					status: 202,
					headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
				});
			} catch (queueError) {
				console.error('[api/orders] D1 and failover queue both unavailable', queueError);
			}
		}
		console.error('[api/orders] failed to create order', err);
		return jsonError('Could not place order. Please try again.', 500);
	}
};
