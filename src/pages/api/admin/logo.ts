import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { isAuthed } from '../../../lib/admin-auth';
import { logoCacheKey } from '../../../lib/logo-cache';

export const prerender = false;

const MAX_BYTES = 2 * 1024 * 1024; // 2 MB
const ALLOWED = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];

/** Upload/replace the header logo (stored in D1 as base64). Admin-only. */
export const POST: APIRoute = async ({ request }) => {
	if (!isAuthed(request)) {
		return new Response('Unauthorized', { status: 401 });
	}

	try {
		const form = await request.formData();
		const file = form.get('logo');
		if (!(file instanceof File) || file.size === 0) {
			return new Response('No file uploaded.', { status: 400 });
		}
		if (file.size > MAX_BYTES) {
			return new Response('File too large (max 2 MB).', { status: 413 });
		}
		const contentType = file.type || 'image/png';
		if (!ALLOWED.includes(contentType)) {
			return new Response('Unsupported image type. Use PNG, JPEG, WEBP, or SVG.', { status: 415 });
		}

		const bytes = new Uint8Array(await file.arrayBuffer());
		let binary = '';
		for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
		const base64 = btoa(binary);

		await env.DB.prepare(
			`INSERT INTO site_assets (key, content_type, data, updated_at)
			 VALUES ('logo', ?, ?, datetime('now'))
			 ON CONFLICT(key) DO UPDATE SET content_type = excluded.content_type, data = excluded.data, updated_at = excluded.updated_at`
		)
			.bind(contentType, base64)
			.run();

		// The storefront logo is edge-cached. Clear it immediately after an
		// admin replacement so the next visitor receives the newly optimized file.
		try {
			await caches.default.delete(logoCacheKey(request.url));
		} catch {}

		// Redirect back to admin so the browser shows the refreshed logo.
		const url = new URL(request.url);
		return Response.redirect(new URL('/admin/', url.origin).toString(), 303);
	} catch (err) {
		console.error('[api/admin/logo] upload failed', err);
		return new Response('Upload failed.', { status: 500 });
	}
};
