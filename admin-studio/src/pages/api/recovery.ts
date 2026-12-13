import type { APIRoute } from 'astro';
import { logAction, saveRecoveryUpdate } from '../../lib/studio-db';
import { studioPath, studioRelativePath } from '../../lib/base';

export const prerender = false;

export const POST: APIRoute = async ({ request, locals }) => {
	const session = locals.studioSession;
	if (!session || !['owner','support'].includes(session.role)) return Response.json({ ok: false, error: 'forbidden' }, { status: 403 });
	let form: FormData;
	try { form = await request.formData(); } catch { return Response.json({ ok: false, error: 'bad_body' }, { status: 400 }); }
	const leadKey = String(form.get('lead_key') || '').trim();
	const method = String(form.get('method') || '');
	const status = String(form.get('status') || '');
	const note = String(form.get('note') || '').trim();
	const returnTo = studioRelativePath(String(form.get('return_to') || '/recovery'));
	if (!/^(?:cod|prepaid):[A-Za-z0-9_-]{1,100}$/.test(leadKey) || !['cod','prepaid'].includes(method) || !['open','contacted','recovered','not_interested'].includes(status)) {
		return Response.json({ ok: false, error: 'invalid_fields' }, { status: 400 });
	}
	try {
		await saveRecoveryUpdate(leadKey, method, status, note, session.role);
		await logAction(session.role, 'recovery-update', leadKey, `${status}${note ? ` · ${note.slice(0,80)}` : ''}`, true);
	} catch (error) {
		console.error('[studio] recovery update failed', error);
		return Response.json({ ok: false, error: 'write_failed' }, { status: 500 });
	}
	const location = returnTo.startsWith('/recovery') && !/[\r\n]/.test(returnTo) && returnTo.length <= 2000 ? returnTo : '/recovery';
	return new Response(null, { status: 303, headers: { Location: studioPath(location) } });
};
