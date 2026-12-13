import type { APIRoute } from 'astro';
import { env, waitUntil } from 'cloudflare:workers';

export const prerender = false;

const WIDTHS = new Set([160, 480, 720, 900]);

export const GET: APIRoute = async ({ params, request }) => {
	const id = String(params.id || '');
	if (!/^[a-z0-9_-]{20,100}$/i.test(id)) return new Response('Not found', { status: 404 });
	const requestedWidth = Number(new URL(request.url).searchParams.get('width') || 900);
	const width = WIDTHS.has(requestedWidth) ? requestedWidth : 900;
	const cacheKey = new Request(new URL(`/api/catalog/image/${id}?width=${width}`, request.url).toString());
	try {
		const cached = await caches.default.match(cacheKey);
		if (cached) return cached;
	} catch {}

	try {
		const chunks = await env.DB.prepare(
			`SELECT content_type,data FROM catalog_image_chunks WHERE image_id=? ORDER BY chunk_index ASC`
		).bind(id).all<{ content_type: string; data: ArrayBuffer }>();
		if (!chunks.results?.length) return new Response('Not found', { status: 404 });
		const parts = chunks.results.map((row) => new Uint8Array(row.data));
		const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
		const source = new Uint8Array(total);
		let offset = 0;
		for (const part of parts) { source.set(part, offset); offset += part.byteLength; }
		const stream = new Blob([source], { type: chunks.results[0].content_type }).stream();
		const transformed = await env.IMAGES.input(stream)
			.transform({ width, fit: 'scale-down' })
			.output({ format: 'image/webp', quality: width === 160 ? 78 : 82 });
		const output = transformed.response();
		const headers = new Headers(output.headers);
		headers.set('Cache-Control', 'public, max-age=31536000, immutable');
		headers.set('CDN-Cache-Control', 'public, max-age=31536000, immutable');
		headers.set('X-Content-Type-Options', 'nosniff');
		const response = new Response(output.body, { status: output.status, headers });
		try { waitUntil(caches.default.put(cacheKey, response.clone())); } catch {}
		return response;
	} catch (error) {
		console.error('[catalog/image] delivery failed', error);
		return new Response('Image unavailable', { status: 503 });
	}
};
