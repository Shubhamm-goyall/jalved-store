import type { APIRoute } from 'astro';
import { finalizeCashfreeOrder, validCashfreeOrderId } from '../../../lib/cashfree-order';
import { confirmCashfreeDuringD1Outage } from '../../../lib/cashfree-outage';
import { isTransientD1Error } from '../../../lib/d1-retry';
import { enqueueCashfreeFinalize } from '../../../lib/order-failover';

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
	const orderId = new URL(request.url).searchParams.get('order_id')?.trim() || '';
	if (!validCashfreeOrderId(orderId)) return Response.json({ ok: false, status: 'missing' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
	try {
		const result = await finalizeCashfreeOrder(orderId);
		return Response.json(result, { status: result.ok ? 200 : result.status === 'failed' || result.status === 'missing' ? 404 : 202, headers: { 'Cache-Control': 'no-store' } });
	} catch (error) {
		console.error('[cashfree/status] failed', error);
		if (isTransientD1Error(error)) {
			try {
				const result = await confirmCashfreeDuringD1Outage(orderId);
				return Response.json(result, {
					status: result.ok ? 200 : result.status === 'active' || result.status === 'failed' ? 404 : 202,
					headers: { 'Cache-Control': 'no-store' },
				});
			} catch (outageError) {
				console.error('[cashfree/status] D1-independent verification failed', outageError);
				try { await enqueueCashfreeFinalize(orderId); }
				catch (queueError) { console.error('[cashfree/status] failover queue unavailable', queueError); }
			}
		}
		return Response.json({ ok: false, status: 'processing' }, { status: 202, headers: { 'Cache-Control': 'no-store' } });
	}
};
