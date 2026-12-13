import type { APIRoute } from 'astro';
import { addOrderNote, logAction } from '../../lib/studio-db';
import { studioPath } from '../../lib/base';

export const prerender = false;

// Adds an internal note to an order. Notes live in the studio's own database
// (order_notes) — the production order row is never touched. Middleware maps
// /api/notes to the 'orders' resource, so owner and support roles can post.
export const POST: APIRoute = async ({ request, locals }) => {
	const session = locals.studioSession;
	if (!session || !['owner', 'support'].includes(session.role)) return Response.json({ ok: false, error: 'forbidden' }, { status: 403 });

	let form: FormData;
	try { form = await request.formData(); } catch { return Response.json({ ok: false, error: 'bad_body' }, { status: 400 }); }

	const orderNumber = String(form.get('order_number') || '').trim().slice(0, 40);
	const note = String(form.get('note') || '').trim();
	if (!orderNumber || !note) return Response.json({ ok: false, error: 'missing_fields' }, { status: 400 });

	try {
		await addOrderNote(orderNumber, note, session.role);
		await logAction(session.role, 'order-note', orderNumber, note.slice(0, 120), true);
	} catch (error) {
		console.error('[studio] note write failed', error);
		return Response.json({ ok: false, error: 'write_failed' }, { status: 500 });
	}

	// Form posts navigate back to the order page; fetch() callers get JSON.
	if ((request.headers.get('accept') || '').includes('text/html')) {
		return new Response(null, { status: 303, headers: { Location: studioPath(`/orders/${encodeURIComponent(orderNumber)}`) } });
	}
	return Response.json({ ok: true });
};
