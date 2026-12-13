import type { APIRoute } from 'astro';
import { isAuthed } from '../../../lib/admin-auth';
import { acquireNimbusBackfillLock, releaseNimbusBackfillLock, runNimbusHistoricalBackfill } from '../../../lib/nimbus-backfill';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
	if (!isAuthed(request)) return new Response('Unauthorized', { status: 401 });
	let dryRun = true;
	let accountId = '';
	try {
		const form = await request.formData();
		dryRun = form.get('dry_run') !== '0';
		accountId = String(form.get('account_id') || '').trim();
	} catch {
		/* Preview is the fail-safe default. */
	}
	const lock = await acquireNimbusBackfillLock();
	if (!lock) return Response.json({ ok: false, error: 'A Nimbus backfill is already running. Wait five minutes before retrying.' }, { status: 409 });
	try {
		const result = await runNimbusHistoricalBackfill(dryRun, accountId || undefined);
		return Response.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
	} catch (error) {
		console.error('[admin/nimbus-backfill] stopped safely', error);
		return Response.json({ ok: false, error: error instanceof Error ? error.message : 'Nimbus backfill failed safely.' }, { status: 502 });
	} finally {
		await releaseNimbusBackfillLock(lock).catch((error) => console.error('[admin/nimbus-backfill] lock release failed', error));
	}
};
