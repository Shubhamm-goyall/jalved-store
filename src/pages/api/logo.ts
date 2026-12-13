import type { APIRoute } from 'astro';
import { env, waitUntil } from 'cloudflare:workers';
import { logoCacheKey } from '../../lib/logo-cache';

export const prerender = false;

type AssetRow = { content_type: string; data: string };
type RuntimeEnv = typeof env & { IMAGES?: ImagesBinding };

const runtimeEnv = env as RuntimeEnv;

function cacheHeaders(headers = new Headers()): Headers {
	const output = new Headers(headers);
	// Every edge miss here costs a Worker invocation plus a D1 read. The upload
	// handler purges its colo immediately. A one-hour lifetime bounds how long
	// another colo can retain a superseded owner-uploaded logo without turning
	// routine page loads into repeated D1 reads.
	output.set('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
	output.set('CDN-Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
	return output;
}

async function compactLogo(stream: ReadableStream<Uint8Array>, contentType: string): Promise<Response> {
	if (!runtimeEnv.IMAGES || contentType === 'image/svg+xml') {
		return new Response(stream, { headers: cacheHeaders(new Headers({ 'Content-Type': contentType })) });
	}
	const result = await runtimeEnv.IMAGES
		.input(stream)
		.transform({ width: 180, height: 100, fit: 'contain', background: 'transparent' })
		.output({ format: 'image/webp', quality: 82 });
	const transformed = result.response();
	return new Response(transformed.body, {
		status: transformed.status,
		headers: cacheHeaders(transformed.headers),
	});
}

/**
 * Serves the current header logo. If the owner has uploaded one via /admin it
 * comes from D1 (base64); otherwise we fall back to the bundled static
 * /logo.png asset so the header never breaks.
 */
export const GET: APIRoute = async ({ request }) => {
	const key = logoCacheKey(request.url);
	try {
		const cached = await caches.default.match(key);
		if (cached) return cached;
	} catch {}

	try {
		const row = await env.DB.prepare('SELECT content_type, data FROM site_assets WHERE key = ?')
			.bind('logo')
			.first<AssetRow>();

		if (row && row.data) {
			const binary = atob(row.data);
			const bytes = new Uint8Array(binary.length);
			for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
			const response = await compactLogo(new Response(bytes).body!, row.content_type || 'image/png');
			try { waitUntil(caches.default.put(key, response.clone())); } catch {}
			return response;
		}
	} catch (err) {
		console.error('[api/logo] lookup failed, using static fallback', err);
	}

	// Fallback: serve the bundled static asset.
	const asset = await env.ASSETS.fetch(new URL('/logo.png', request.url));
	if (!asset.ok || !asset.body) return asset;
	try {
		const response = await compactLogo(asset.clone().body!, asset.headers.get('Content-Type') || 'image/png');
		try { waitUntil(caches.default.put(key, response.clone())); } catch {}
		return response;
	} catch {
		return new Response(asset.body, { status: asset.status, headers: cacheHeaders(asset.headers) });
	}
};
