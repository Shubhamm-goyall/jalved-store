import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { finalizeCashfreeOrder, validCashfreeOrderId } from '../../../lib/cashfree-order';
import { confirmCashfreeDuringD1Outage } from '../../../lib/cashfree-outage';
import { isTransientD1Error } from '../../../lib/d1-retry';
import { enqueueCashfreeFinalize } from '../../../lib/order-failover';

export const prerender = false;

function thankYou(request: Request, args: { payment: 'paid' | 'processing' | 'failed'; orderNumber?: string; trackingToken?: string; cashfreeOrderId?: string }) {
	const typedEnv = env as typeof env & { PUBLIC_STORE_ORIGIN?: string };
	// Canonical trailing-slash path: the bare path costs the customer an extra
	// 301 hop on a flaky mobile connection right after payment.
	const url = new URL('/thank-you/', typedEnv.PUBLIC_STORE_ORIGIN || new URL(request.url).origin);
	url.searchParams.set('method', 'online');
	url.searchParams.set('payment', args.payment);
	if (args.orderNumber) url.searchParams.set('order', args.orderNumber);
	if (args.trackingToken) url.searchParams.set('tracking', args.trackingToken);
	if (args.cashfreeOrderId) url.searchParams.set('cashfree_order_id', args.cashfreeOrderId);
	return new Response(null, { status: 303, headers: { Location: url.toString(), 'Cache-Control': 'no-store' } });
}

export const GET: APIRoute = async ({ request }) => {
	const orderId = new URL(request.url).searchParams.get('order_id')?.trim() || '';
	if (!validCashfreeOrderId(orderId)) return thankYou(request, { payment: 'failed' });

	try {
		const result = await finalizeCashfreeOrder(orderId);
		if (result.ok && result.orderNumber) {
			return thankYou(request, { payment: 'paid', orderNumber: result.orderNumber, trackingToken: result.trackingToken });
		}
		// Cashfree leaves an abandoned/cancelled hosted checkout in ACTIVE state.
		// A customer who returns in that state should be offered a clear retry,
		// not left on an indefinite confirming screen.
		if (result.status === 'active' || result.status === 'failed' || result.status === 'missing') {
			return thankYou(request, { payment: 'failed' });
		}
		return thankYou(request, { payment: 'processing', cashfreeOrderId: orderId });
	} catch (error) {
		console.error('[cashfree/return] verification failed', error);
		if (isTransientD1Error(error)) {
			try {
				const result = await confirmCashfreeDuringD1Outage(orderId);
				if (result.ok) return thankYou(request, { payment: 'paid', orderNumber: result.orderNumber });
				if (result.status === 'active' || result.status === 'failed') return thankYou(request, { payment: 'failed' });
			} catch (outageError) {
				console.error('[cashfree/return] D1-independent verification failed', outageError);
				try { await enqueueCashfreeFinalize(orderId); }
				catch (queueError) { console.error('[cashfree/return] failover queue unavailable', queueError); }
			}
		}
		return thankYou(request, { payment: 'processing', cashfreeOrderId: orderId });
	}
};
