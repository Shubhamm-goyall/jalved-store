import { env } from 'cloudflare:workers';
import type { APIRoute } from 'astro';
import { isAuthed } from '../../../lib/admin-auth';
import { transliterateHindiForNimbus } from '../../../lib/hindi-transliteration';

export const prerender = false;

// Owner-only provider health check. Uses a fixed fictional address, does not
// touch D1, and never creates or changes a Nimbus order.
export const POST: APIRoute = async ({ request }) => {
	if (!isAuthed(request)) return new Response('Unauthorized', { status: 401 });
	const apiKey = (env as typeof env & { GEMINI_API_KEY?: string }).GEMINI_API_KEY?.trim();
	if (!apiKey) return Response.json({ ok: false, error: 'GEMINI_API_KEY is not configured.' }, { status: 400 });

	const startedAt = Date.now();
	try {
		const result = await transliterateHindiForNimbus({
			name: 'Test Customer',
			address: 'मकान 12, गली नंबर 4',
			landmark: 'हनुमान मंदिर के पास',
			city: 'लखनऊ',
			state: 'उत्तर प्रदेश',
		}, { apiKey });
		return Response.json({
			ok: true,
			provider: 'Gemini 3.1 Flash-Lite',
			latencyMs: Date.now() - startedAt,
			sample: result,
		}, { headers: { 'Cache-Control': 'no-store' } });
	} catch (error) {
		return Response.json({
			ok: false,
			error: error instanceof Error ? error.message.slice(0, 300) : 'Gemini transliteration test failed.',
		}, { status: 502, headers: { 'Cache-Control': 'no-store' } });
	}
};
