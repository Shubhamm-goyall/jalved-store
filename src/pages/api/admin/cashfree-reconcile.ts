import type { APIRoute } from 'astro';
import { reconcileCashfreePayments } from '../../../lib/cashfree-order';
import { isAuthed } from '../../../lib/admin-auth';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
	if (!isAuthed(request)) return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
	try {
		const results = await reconcileCashfreePayments(20);
		const succeeded = results.filter((result) => result.ok).length;
		return Response.json({ ok: true, attempted: results.length, succeeded, failed: results.length - succeeded, results });
	} catch (error) {
		console.error('[admin/cashfree-reconcile] failed', error);
		return Response.json({ ok: false, error: error instanceof Error ? error.message : 'Cashfree reconciliation failed.' }, { status: 500 });
	}
};
