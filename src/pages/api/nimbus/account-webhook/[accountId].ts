import type { APIRoute } from 'astro';
import { handleNimbusWebhook } from '../webhook';

export const prerender = false;

export const POST: APIRoute = async ({ request, params }) => {
	const accountId = String(params.accountId || '');
	if (!/^np_[a-f0-9]{32}$/.test(accountId)) {
		return Response.json({ ok: false, error: 'invalid_account' }, { status: 404 });
	}
	return handleNimbusWebhook(request, accountId);
};

export const GET: APIRoute = async () => Response.json(
	{ ok: false, error: 'method_not_allowed' },
	{ status: 405, headers: { Allow: 'POST' } },
);
