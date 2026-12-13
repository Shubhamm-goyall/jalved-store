import type { APIRoute } from 'astro';
import { isAuthed } from '../../../lib/admin-auth';
import { reconcilePendingPayments } from '../../../lib/payu-reconcile';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
	if (!isAuthed(request)) return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
	try {
		const results = await reconcilePendingPayments(20);
		const succeeded = results.filter((result) => result.ok).length;
		return Response.json({ ok: true, attempted: results.length, succeeded, failed: results.length - succeeded, results });
	} catch (error) {
		console.error('[admin/payu-reconcile] failed', error);
		return Response.json({ ok: false, error: error instanceof Error ? error.message : 'PayU reconciliation failed.' }, { status: 500 });
	}
};
