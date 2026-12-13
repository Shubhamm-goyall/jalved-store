import type { APIRoute } from 'astro';
import { logAction, setProductTimezone } from '../../lib/studio-db';
import { isReportingTimezone, timezoneById } from '../../lib/timezones';
import { studioPath } from '../../lib/base';

export const prerender = false;

// Sets the reporting timezone for one product. The value lives in the Studio
// database (product_timezones) — the production catalogue is never written.
// Middleware maps /api/product-timezone to the 'products' resource; only the
// owner may change reporting configuration.
export const POST: APIRoute = async ({ request, locals }) => {
	const session = locals.studioSession;
	if (!session || session.role !== 'owner') return Response.json({ ok: false, error: 'forbidden' }, { status: 403 });

	let form: FormData;
	try { form = await request.formData(); } catch { return Response.json({ ok: false, error: 'bad_body' }, { status: 400 }); }

	const slug = String(form.get('slug') || '').trim().slice(0, 120);
	const timezoneId = String(form.get('timezone') || '').trim();
	if (!slug || !isReportingTimezone(timezoneId)) {
		return Response.json({ ok: false, error: 'invalid_fields' }, { status: 400 });
	}

	const zone = timezoneById(timezoneId);
	try {
		await setProductTimezone(slug, zone.offsetMinutes, zone.label, session.role);
		await logAction(session.role, 'product-timezone', slug, `${zone.id} (${zone.label})`, true);
	} catch (error) {
		console.error('[studio] product timezone write failed', error);
		return Response.json({ ok: false, error: 'write_failed' }, { status: 500 });
	}

	const returnTo = String(form.get('return_to') || '');
	const safeReturn = returnTo.startsWith('/') && !returnTo.startsWith('//') && !/[\r\n]/.test(returnTo)
		? returnTo
		: studioPath('/products');
	if ((request.headers.get('accept') || '').includes('text/html')) {
		return new Response(null, { status: 303, headers: { Location: safeReturn } });
	}
	return Response.json({ ok: true, timezone: zone });
};
