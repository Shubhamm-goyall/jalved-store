import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { isAuthed } from '../../../lib/admin-auth';
import { nimbusHmacBase64 } from '../../../lib/nimbus-webhook';
import { resolveNimbusWebhookSecret } from '../../../lib/nimbus-webhook-config';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
	if (!isAuthed(request)) return new Response('Unauthorized', { status: 401 });
	const secret = await resolveNimbusWebhookSecret();
	if (!secret) return Response.json({ ok: false, error: 'Save a webhook secret first.' }, { status: 400 });

	const payload = JSON.stringify({
		order_number: 'JV-WEBHOOK-TEST',
		awb_number: `JVTEST${Date.now()}`,
		status: 'in transit',
		event_time: new Date().toISOString().replace('T', ' ').slice(0, 19),
	});
	const signature = await nimbusHmacBase64(secret, new TextEncoder().encode(payload));
	const origin = (env as typeof env & { PUBLIC_STORE_ORIGIN?: string }).PUBLIC_STORE_ORIGIN || 'https://jalveda.store';
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 4_000);
	try {
		const response = await fetch(`${origin.replace(/\/$/, '')}/api/nimbus/webhook`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'X-Hmac-SHA256': signature },
			body: payload,
			redirect: 'manual',
			signal: controller.signal,
		});
		const result = await response.json().catch(() => null) as Record<string, unknown> | null;
		const ok = response.status === 200 && result?.ok === true && result.matched === false;
		return Response.json({
			ok,
			status: response.status,
			redirected: response.status >= 300 && response.status < 400,
			message: ok ? 'Signed webhook accepted with 200 OK and no production order write.' : 'Webhook self-test did not receive the expected acknowledgement.',
		}, { status: ok ? 200 : 502 });
	} catch (error) {
		return Response.json({ ok: false, error: error instanceof Error ? error.message : 'Webhook self-test failed.' }, { status: 502 });
	} finally {
		clearTimeout(timeout);
	}
};
