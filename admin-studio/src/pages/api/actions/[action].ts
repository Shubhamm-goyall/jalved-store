import type { APIRoute } from 'astro';
import { isStoreAction, runStoreAction } from '../../../lib/store-actions';
import { logAction } from '../../../lib/studio-db';

export const prerender = false;

// Owner-only operational actions, proxied to the storefront Worker's admin
// APIs. Middleware routes /api/actions/* through the 'operations' permission,
// so only an owner session ever reaches this handler. Every invocation is
// recorded in the studio audit log — success or failure.
export const POST: APIRoute = async ({ params, request, locals }) => {
	const session = locals.studioSession;
	if (!session || session.role !== 'owner') return Response.json({ ok: false, error: 'forbidden' }, { status: 403 });

	const action = String(params.action || '');
	if (!isStoreAction(action)) return Response.json({ ok: false, error: 'unknown_action' }, { status: 404 });

	let body: FormData | undefined;
	if ((request.headers.get('content-type') || '').includes('form')) {
		try { body = await request.formData(); } catch { body = undefined; }
	}

	const result = await runStoreAction(action, body);
	try { await logAction(session.role, action, null, result.detail.slice(0, 300), result.ok); } catch (error) { console.error('[studio] audit write failed', error); }
	return Response.json({ ok: result.ok, status: result.status, detail: result.detail }, { status: result.ok ? 200 : 502 });
};
