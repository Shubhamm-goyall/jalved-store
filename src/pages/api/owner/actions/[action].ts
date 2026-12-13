import type { APIRoute } from 'astro';
import { getAdminToken } from '../../../../lib/admin-auth';
import { ownerAudit } from '../../../../lib/nimbus-accounts';
import { verifyOwnerSession } from '../../../../lib/owner-auth';
import { POST as cashfreeReconcile } from '../../admin/cashfree-reconcile';
import { POST as geminiTest } from '../../admin/gemini-transliteration-test';
import { POST as logoUpload } from '../../admin/logo';
import { POST as nimbusBackfill } from '../../admin/nimbus-backfill';
import { POST as nimbusRetry } from '../../admin/nimbus-retry';

export const prerender = false;

type Handler = typeof cashfreeReconcile;
const handlers: Record<string, Handler> = {
	'cashfree-reconcile': cashfreeReconcile,
	'gemini-transliteration-test': geminiTest,
	'logo': logoUpload,
	'nimbus-backfill': nimbusBackfill,
	'nimbus-retry': nimbusRetry,
};

function internalRequest(request: Request, action: string, body?: FormData): Request {
	const url = new URL(request.url);
	url.pathname = `/api/admin/${action}`;
	const headers = new Headers(request.headers);
	headers.set('cookie', `jv_admin=${encodeURIComponent(getAdminToken())}`);
	headers.delete('content-length');
	headers.delete('content-type');
	return new Request(url, {
		method: 'POST',
		headers,
		body,
		redirect: 'manual',
	});
}

export const POST: APIRoute = async (context) => {
	const session = await verifyOwnerSession(context.request);
	if (!session) return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
	const action = String(context.params.action || '');
	const handler = handlers[action];
	if (!handler) return Response.json({ ok: false, error: 'Unknown owner action.' }, { status: 404 });
	let form: FormData | undefined;
	if ((context.request.headers.get('content-type') || '').includes('form')) {
		try { form = await context.request.formData(); } catch { form = undefined; }
	}
	try {
		const response = await handler({ ...context, request: internalRequest(context.request, action, form) });
		const text = await response.text();
		const ok = response.ok || response.status === 302 || response.status === 303;
		await ownerAudit(session.subject, action, String(form?.get('account_id') || '') || null, text.slice(0, 500) || `HTTP ${response.status}`, ok);
		if ((response.headers.get('content-type') || '').includes('application/json')) {
			return new Response(text, {
				status: response.status,
				headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
			});
		}
		return Response.json({ ok, status: response.status, detail: text.slice(0, 1000) }, { status: ok ? 200 : response.status });
	} catch (error) {
		const message = error instanceof Error ? error.message : 'Owner action failed.';
		await ownerAudit(session.subject, action, null, message, false);
		return Response.json({ ok: false, error: message }, { status: 500 });
	}
};
