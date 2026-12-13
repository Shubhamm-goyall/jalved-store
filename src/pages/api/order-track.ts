import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';

export const prerender = false;

// Where the live order status lives (the ops/BPO app, which holds the AWB and
// talks to the courier). We call it server-side and add the shared key so the
// key is never exposed to the browser.
const TRACK_ENDPOINT =
	(env as unknown as Record<string, string | undefined>).TRACK_ENDPOINT ||
	'https://nimbusbpo-production.up.railway.app/api/track';

export const POST: APIRoute = async ({ request }) => {
	const len = Number(request.headers.get('content-length') || 0);
	if (len > 1024) return Response.json({ error: 'Invalid request' }, { status: 413 });

	let phone = '';
	try {
		phone = String(((await request.json()) as { phone?: unknown })?.phone ?? '');
	} catch {
		return Response.json({ error: 'Invalid request' }, { status: 400 });
	}
	const digits = phone.replace(/\D/g, '').slice(-10);
	if (digits.length !== 10) {
		return Response.json({ error: 'Enter a valid 10-digit mobile number' }, { status: 400 });
	}

	const key = (env as unknown as Record<string, string | undefined>).TRACK_API_SECRET;
	try {
		const upstream = await fetch(TRACK_ENDPOINT, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...(key ? { 'x-track-key': key } : {}) },
			body: JSON.stringify({ phone: digits }),
			signal: AbortSignal.timeout(15000),
		});
		if (!upstream.ok) {
			const detail = (await upstream.json().catch(() => ({}))) as { error?: string };
			const status = upstream.status === 400 ? 400 : 502;
			return Response.json({ error: detail.error || 'Could not fetch your orders right now.' }, { status });
		}
		const data = await upstream.json();
		return Response.json(data, { headers: { 'Cache-Control': 'no-store' } });
	} catch (err) {
		console.error('[api/order-track] upstream failed', err);
		return Response.json(
			{ error: 'Tracking is busy right now — please try again in a moment.' },
			{ status: 502, headers: { 'Cache-Control': 'no-store' } }
		);
	}
};
