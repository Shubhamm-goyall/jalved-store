import type { APIRoute } from 'astro';
import { isAuthed } from '../../../lib/admin-auth';
import { resolveNimbusCreds, buildNimbusOrderForm, type NimbusOrder } from '../../../lib/nimbus';

export const prerender = false;

const NIMBUS_BASE = 'https://ship.nimbuspost.com/api';

// Admin-gated diagnostic: creates ONE clearly-labelled test order in Nimbus and
// returns the exact fields we sent + Nimbus's raw response, so we can confirm
// warehouse/weight/dimensions are accepted. Cancel the "DIAG…" order in Nimbus.
// GET ?fetch=<id> → pull a created order back so we can inspect stored weight/warehouse.
export const GET: APIRoute = async ({ request }) => {
	if (!isAuthed(request)) return new Response('Unauthorized', { status: 401 });
	const c = await resolveNimbusCreds();
	if (!c.apiKey) return Response.json({ ok: false, error: 'No API key configured.' });
	const id = new URL(request.url).searchParams.get('fetch') || '';
	if (!id) return Response.json({ ok: false, error: 'Pass ?fetch=<order_id>' });
	const res = await fetch(`${NIMBUS_BASE}/orders/${id}`, { headers: { 'NP-API-KEY': c.apiKey } });
	const raw = await res.json().catch(() => ({ parseError: true }));
	return Response.json({ ok: res.ok, httpStatus: res.status, order: raw });
};

export const POST: APIRoute = async ({ request }) => {
	if (!isAuthed(request)) return new Response('Unauthorized', { status: 401 });

	const c = await resolveNimbusCreds();
	if (!c.apiKey) return Response.json({ ok: false, error: 'No API key configured.' });

	const order: NimbusOrder = {
		orderNumber: 'DIAG' + Date.now().toString(36).toUpperCase(),
		name: 'Diagnostic Test',
		phone: '9999999999',
		address: '1 Test Road, Test Area',
		landmark: 'Near test',
		pincode: '560001',
		city: 'Bengaluru',
		state: 'Karnataka',
		paymentMethod: 'online_requested',
		total: 589,
		items: [{ title: 'Sugar Nabhi Oil', variant: 'Pack of 1', price: 589, qty: 1, slug: 'sugar-nabhi-oil' }],
	};

	const form = buildNimbusOrderForm(order, c);
	const sent: Record<string, string> = {};
	form.forEach((v, k) => (sent[k] = String(v)));

	try {
		const res = await fetch(`${NIMBUS_BASE}/orders/create`, { method: 'POST', headers: { 'NP-API-KEY': c.apiKey }, body: form });
		const raw = await res.json().catch(() => ({ parseError: true }));
		return Response.json({
			ok: res.ok,
			httpStatus: res.status,
			credsConfigured: { hasApiKey: !!c.apiKey, pickupWarehouseId: c.pickupWarehouseId || '(unset)', rtoWarehouseId: c.rtoWarehouseId || '(unset)' },
			sentFields: sent,
			nimbusResponse: raw,
		});
	} catch (err) {
		return Response.json({ ok: false, error: err instanceof Error ? err.message : 'request failed', sentFields: sent });
	}
};
