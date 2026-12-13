import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';

export const prerender = false;

function ok(v: unknown): v is string {
	return typeof v === 'string' && v.trim().length > 0;
}

/** Records one visitor session (deduped by session id) for conversion analytics. */
export const POST: APIRoute = async ({ request }) => {
	const contentLength = Number(request.headers.get('content-length') || 0);
	if (contentLength > 2048) return Response.json({ ok: false }, { status: 413 });
	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return Response.json({ ok: false }, { status: 400 });
	}
	const sid = ok(body.sid) ? (body.sid as string).trim().slice(0, 64) : '';
	if (!sid) return Response.json({ ok: false }, { status: 400 });
	const utm = ok(body.utm_source) ? (body.utm_source as string).slice(0, 120) : null;

	try {
		await env.DB.prepare(
			`INSERT INTO sessions (session_id, utm_source, user_agent) VALUES (?, ?, ?) ON CONFLICT(session_id) DO NOTHING`
		)
			.bind(sid, utm, request.headers.get('user-agent') || null)
			.run();
	} catch (err) {
		console.error('[api/track] failed', err);
	}
	return Response.json({ ok: true });
};
